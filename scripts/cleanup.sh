#!/usr/bin/env bash
# Deletes what CMA Desk created, in the reverse order of the deployment.
#
#   scripts/cleanup.sh <sessions|memory|agent|edge|web|runner-images|core|web-search|all> [--yes]
#
# Without --yes it only counts what it would delete and changes nothing. With --yes it
# deletes. It handles only resources whose name starts with cma-desk or that carry the tag
# Project=cma-desk, and it checks that before each delete. A check that cannot be made (the
# API or the cluster does not answer) counts as failed: the step is refused, never assumed
# to be safe. Run it with --yes only when the owner of the demo has said so: nothing it
# deletes can be brought back.
#
#   sessions       the CMA sessions the session table records, and their records
#   memory         the CMA memory stores of the app (what the agent remembers for each user),
#                  and their records in the session table
#   agent          archives the CMA agent (an agent cannot be deleted) and deletes its SSM parameter
#   edge           the CloudFront distribution and the VPC origin (stack cma-desk-edge)
#   web            the Ingress with its internal ALB, then the namespace cma-desk
#   runner-images  tool runner images the runtime does not use (not part of `all`)
#   core           empties the bucket and the two image repositories, then stack cma-desk-core
#   web-search     the Tokyo stack cma-desk-web-search
#   all            sessions, memory, agent, edge, web, core, web-search, in that order
set -u
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/deploy.sh"

AGENT_PARAMETER="/cma-desk/agent-id"
REPOSITORIES="cma-desk-runner cma-desk-web"
YES=0

awsr() { aws --region "$AWS_REGION" "$@"; }
would() { echo "would delete: $*"; }
done_line() { echo "deleted: $*"; }
refuse() { echo "refused: $*" >&2; return 1; }

# stack_state <stack> <region>: the stack's status, NONE when CloudFormation says it does
# not exist, UNKNOWN when CloudFormation could not be asked
stack_state() {
  local out
  if out=$(aws cloudformation describe-stacks --region "$2" --stack-name "$1" --query "Stacks[0].StackStatus" --output text 2>&1); then
    printf '%s' "$out"
  elif echo "$out" | grep -q "does not exist"; then
    printf 'NONE'
  else
    printf 'UNKNOWN'
  fi
}

# namespace_state: present, absent, or unknown when the cluster could not be asked
namespace_state() {
  local out
  if out=$(kube get namespace "$WEB_NAMESPACE" -o name 2>&1); then
    echo present
  elif echo "$out" | grep -q "NotFound"; then
    echo absent
  else
    echo unknown
  fi
}

# alb_lookup: sets ALB_ARN, empty when the ALB is not there. Fails when ELB could not be asked.
alb_lookup() {
  local out
  ALB_ARN=""
  if out=$(awsr elbv2 describe-load-balancers --names "$WEB_ALB_NAME" --query "LoadBalancers[0].LoadBalancerArn" --output text 2>&1); then
    [ "$out" != "None" ] && ALB_ARN=$out
    return 0
  fi
  echo "$out" | grep -q "LoadBalancerNotFound"
}

# parameter_state: present, absent, or unknown when SSM could not be asked
parameter_state() {
  local out
  if out=$(awsr ssm get-parameter --name "$AGENT_PARAMETER" --query "Parameter.Name" --output text 2>&1); then
    echo present
  elif echo "$out" | grep -q "ParameterNotFound"; then
    echo absent
  else
    echo unknown
  fi
}

# our_name <name>: the name starts with cma-desk
our_name() { case "$1" in cma-desk*) return 0 ;; *) return 1 ;; esac; }

# our_stack <stack> <region>: named cma-desk-* and tagged Project=cma-desk
our_stack() {
  local tag
  our_name "$1" || return 1
  tag=$(aws cloudformation describe-stacks --region "$2" --stack-name "$1" --query "Stacks[0].Tags[?Key=='Project'].Value | [0]" --output text 2>/dev/null)
  [ "$tag" = "cma-desk" ]
}

# delete_stack <stack> <region>
delete_stack() {
  local stack=$1 region=$2 status count
  status=$(stack_state "$stack" "$region")
  if [ "$status" = "NONE" ]; then echo "$stack: not there"; return 0; fi
  if [ "$status" = "UNKNOWN" ]; then refuse "CloudFormation could not be asked about stack $stack"; return 1; fi
  our_stack "$stack" "$region" || { refuse "stack $stack does not carry the tag Project=cma-desk"; return 1; }
  count=$(aws cloudformation list-stack-resources --region "$region" --stack-name "$stack" --query "length(StackResourceSummaries)" --output text 2>/dev/null)
  if [ "$YES" != 1 ]; then would "stack $stack in $region ($status, ${count:-0} resources)"; return 0; fi
  aws cloudformation delete-stack --region "$region" --stack-name "$stack" || return 1
  # one wait gives up after an hour; a CloudFront distribution and a VPC origin stay inside it
  if aws cloudformation wait stack-delete-complete --region "$region" --stack-name "$stack"; then
    done_line "stack $stack in $region"
  else
    echo "$stack: $(stack_status "$stack" "$region"). Failed resources:" >&2
    print_failures "$stack" "$region" >&2
    return 1
  fi
}

# Runs a small Node.js program with the SDKs of web/. CMA has no CLI; the SDK signs the calls.
node_task() {
  (
    unset AWS_BEARER_TOKEN_BEDROCK # the SDK prefers this token over SigV4; CMA needs the role session
    CMA_ROOT=$CMA_ROOT CMA_YES=$YES AWS_REGION=$AWS_REGION node --input-type=module -e "$1"
  )
}

# ---------------------------------------------------------------- sessions
SESSIONS_JS='
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const root = process.env.CMA_ROOT;
const require = createRequire(join(root, "web", "package.json"));
const { AnthropicBedrock } = require("@anthropic-ai/bedrock-sdk");
const { DynamoDBClient, ScanCommand, DeleteItemCommand } = require("@aws-sdk/client-dynamodb");
const { createCma } = await import(pathToFileURL(join(root, "web", "cma.js")).href);
const region = process.env.AWS_REGION;
const table = process.env.CMA_TABLE;
const ddb = new DynamoDBClient({ region });
const found = [];
let start;
do {
  const page = await ddb.send(new ScanCommand({
    TableName: table,
    FilterExpression: "begins_with(sk, :p)",
    ExpressionAttributeValues: { ":p": { S: "sess#" } },
    ExpressionAttributeNames: { "#u": "user" },
    ProjectionExpression: "#u, sk, id",
    ExclusiveStartKey: start,
  }));
  found.push(...(page.Items ?? []));
  start = page.LastEvaluatedKey;
} while (start);
if (process.env.CMA_YES !== "1") {
  console.log(`would delete: ${found.length} CMA session(s) the session table records`);
  process.exit(0);
}
const cma = createCma({ client: new AnthropicBedrock({ awsRegion: region }), agentId: "", runtimeArn: "", bucket: "", region });
let gone = 0;
for (const item of found) {
  await cma.deleteSession(item.id.S); // a session CMA no longer has counts as deleted
  await ddb.send(new DeleteItemCommand({ TableName: table, Key: { user: item.user, sk: item.sk } }));
  gone += 1;
}
console.log(`deleted: ${gone} CMA session(s) and their records`);
'

cleanup_sessions() {
  local table
  table=$(stack_output "$CORE_STACK" TableName)
  if [ -z "$table" ]; then echo "sessions: no session table (cma-desk-core is not deployed)"; return 0; fi
  our_name "$table" || { refuse "the session table's name does not start with cma-desk"; return 1; }
  CMA_TABLE=$table node_task "$SESSIONS_JS"
}

# ---------------------------------------------------------------- memory
# A memory store is a CMA resource outside every stack: the session table holds the only
# pointer from a user to their store. The stores of the app are named cma-desk-memory and
# carry the metadata app=cma-desk (web/cma.js); a store that is not marked so is never deleted.
# A store marked so is deleted with or without a record (a record can be lost), which takes
# one deployment of the app in this account and region for granted.
MEMORY_JS='
import { createRequire } from "node:module";
import { join } from "node:path";
const require = createRequire(join(process.env.CMA_ROOT, "web", "package.json"));
const { AnthropicBedrock } = require("@anthropic-ai/bedrock-sdk");
const { DynamoDBClient, ScanCommand, DeleteItemCommand } = require("@aws-sdk/client-dynamodb");
const region = process.env.AWS_REGION;
const table = process.env.CMA_MEMORY_TABLE;
const ddb = new DynamoDBClient({ region });
const stores = new AnthropicBedrock({ awsRegion: region }).beta.memoryStores;
const ours = (store) => store?.name === "cma-desk-memory" && store?.metadata?.app === "cma-desk";
const records = [];
let start;
do {
  const page = await ddb.send(new ScanCommand({
    TableName: table,
    FilterExpression: "sk = :k",
    ExpressionAttributeValues: { ":k": { S: "memstore" } },
    ExpressionAttributeNames: { "#u": "user" },
    ProjectionExpression: "#u, sk, id",
    ExclusiveStartKey: start,
  }));
  records.push(...(page.Items ?? []));
  start = page.LastEvaluatedKey;
} while (start);
// every store of the app that CMA has, recorded or not: one whose record was lost is found here
const found = new Set();
for await (const store of stores.list({ limit: 100 })) if (ours(store)) found.add(store.id);
// a recorded store is one of the app, or gone
for (const item of records) {
  const id = item.id?.S;
  if (!id || found.has(id)) continue;
  let store = null;
  try {
    store = await stores.retrieve(id);
  } catch (error) {
    if (error?.status !== 404) throw error;
  }
  if (store && !ours(store)) {
    console.error(`refused: a memory store the session table records is named "${store.name}", not cma-desk-memory`);
    process.exit(1);
  }
  if (store) found.add(id);
}
if (process.env.CMA_YES !== "1") {
  console.log(`would delete: ${found.size} CMA memory store(s) of cma-desk and ${records.length} record(s) of them`);
  process.exit(0);
}
for (const id of found) {
  try {
    await stores.delete(id);
  } catch (error) {
    if (error?.status !== 404) throw error; // a store CMA no longer has counts as deleted
  }
}
for (const item of records) await ddb.send(new DeleteItemCommand({ TableName: table, Key: { user: item.user, sk: item.sk } }));
console.log(`deleted: ${found.size} CMA memory store(s) and ${records.length} record(s) of them`);
'

cleanup_memory() {
  local table
  table=$(stack_output "$CORE_STACK" TableName)
  if [ -z "$table" ]; then echo "memory: no session table (cma-desk-core is not deployed)"; return 0; fi
  our_name "$table" || { refuse "the session table's name does not start with cma-desk"; return 1; }
  CMA_MEMORY_TABLE=$table node_task "$MEMORY_JS"
}

# ---------------------------------------------------------------- agent
AGENT_JS='
import { createRequire } from "node:module";
import { join } from "node:path";
const require = createRequire(join(process.env.CMA_ROOT, "web", "package.json"));
const { AnthropicBedrock } = require("@anthropic-ai/bedrock-sdk");
const { SSMClient, GetParameterCommand, DeleteParameterCommand } = require("@aws-sdk/client-ssm");
const region = process.env.AWS_REGION;
const name = process.env.CMA_PARAMETER;
const ssm = new SSMClient({ region });
let id = "";
try {
  id = (await ssm.send(new GetParameterCommand({ Name: name }))).Parameter?.Value ?? "";
} catch (error) {
  if (error?.name !== "ParameterNotFound") throw error;
}
if (!id) {
  console.log(`agent: ${name} is not there`);
  process.exit(0);
}
const client = new AnthropicBedrock({ awsRegion: region });
let agent = null;
try {
  agent = await client.beta.agents.retrieve(id);
} catch (error) {
  if (error?.status !== 404) throw error;
}
if (agent && agent.name !== "cma-desk") {
  console.error(`refused: the agent ${name} points at is named "${agent.name}", not cma-desk`);
  process.exit(1);
}
const live = agent && !agent.archived_at;
if (process.env.CMA_YES !== "1") {
  console.log(`would delete: the SSM parameter ${name}${live ? ", and archive the agent cma-desk" : " (its agent is already archived or gone)"}`);
  process.exit(0);
}
if (live) await client.beta.agents.archive(id);
await ssm.send(new DeleteParameterCommand({ Name: name }));
console.log(`deleted: the SSM parameter ${name}${live ? "; archived the agent cma-desk" : ""}`);
'

cleanup_agent() {
  CMA_PARAMETER=$AGENT_PARAMETER node_task "$AGENT_JS"
}

# ---------------------------------------------------------------- edge
cleanup_edge() {
  delete_stack "$EDGE_STACK" "$AWS_REGION"
}

# ---------------------------------------------------------------- web
cleanup_web() {
  local has_namespace=0 objects=0 arn label tag i edge
  case "$(namespace_state)" in
    unknown) refuse "the cluster could not be asked about namespace $WEB_NAMESPACE"; return 1 ;;
    present) has_namespace=1 ;;
  esac
  if [ "$has_namespace" = 1 ]; then
    label=$(kube get namespace "$WEB_NAMESPACE" -o jsonpath='{.metadata.labels.app\.kubernetes\.io/part-of}' 2>/dev/null)
    [ "$label" = "cma-desk" ] || { refuse "namespace $WEB_NAMESPACE does not carry the label app.kubernetes.io/part-of=cma-desk"; return 1; }
    objects=$(kube -n "$WEB_NAMESPACE" get deployments,services,ingresses,poddisruptionbudgets,serviceaccounts -o name 2>/dev/null | grep -c .)
  fi
  alb_lookup || { refuse "ELB could not be asked about ALB $WEB_ALB_NAME"; return 1; }
  arn=$ALB_ARN
  if [ -n "$arn" ]; then
    tag=$(awsr elbv2 describe-tags --resource-arns "$arn" --query "TagDescriptions[0].Tags[?Key=='Project'].Value | [0]" --output text 2>/dev/null)
    [ "$tag" = "cma-desk" ] || { refuse "ALB $WEB_ALB_NAME does not carry the tag Project=cma-desk"; return 1; }
  fi
  if [ "$has_namespace" = 0 ] && [ -z "$arn" ]; then echo "web: namespace $WEB_NAMESPACE and ALB $WEB_ALB_NAME are not there"; return 0; fi
  if [ "$YES" != 1 ]; then
    would "namespace $WEB_NAMESPACE ($objects objects)$([ -n "$arn" ] && echo " and the internal ALB $WEB_ALB_NAME its Ingress owns")"
    return 0
  fi
  edge=$(stack_state "$EDGE_STACK" "$AWS_REGION")
  if [ "$edge" != "NONE" ]; then
    refuse "stack $EDGE_STACK still exists (or could not be asked about: $edge) and its VPC origin points at the ALB: run 'cleanup.sh edge --yes' first"
    return 1
  fi
  if [ "$has_namespace" = 1 ]; then
    # the load balancer controller deletes the ALB before it lets the Ingress go
    kube -n "$WEB_NAMESPACE" delete ingress cma-desk-web --ignore-not-found --wait=true --timeout=600s || return 1
  fi
  ALB_ARN=unknown
  for i in $(seq 1 60); do
    alb_lookup && [ -z "$ALB_ARN" ] && break
    ALB_ARN=unknown
    sleep 10
  done
  if [ -n "$ALB_ARN" ]; then echo "ALB $WEB_ALB_NAME is still there after 10 minutes; the namespace was not deleted" >&2; return 1; fi
  if [ "$has_namespace" = 1 ]; then
    kube delete namespace "$WEB_NAMESPACE" --wait=true --timeout=600s || return 1
  fi
  done_line "namespace $WEB_NAMESPACE and the internal ALB $WEB_ALB_NAME"
}

# ---------------------------------------------------------------- images
# image_ids <repository> [tag to keep]: one "imageDigest=..." per line
image_ids() {
  awsr ecr describe-images --repository-name "$1" --output json 2>/dev/null \
    | jq -r --arg keep "${2:-}" '.imageDetails[] | select($keep == "" or ((.imageTags // []) | index($keep) | not)) | "imageDigest=\(.imageDigest)"'
}

# delete_images <repository> [tag to keep]
delete_images() {
  local repository=$1 keep=${2:-} ids count
  our_name "$repository" || { refuse "repository $repository does not start with cma-desk"; return 1; }
  if ! awsr ecr describe-repositories --repository-names "$repository" >/dev/null 2>&1; then echo "$repository: not there"; return 0; fi
  ids=$(image_ids "$repository" "$keep")
  count=$(printf '%s' "$ids" | grep -c .)
  if [ "$YES" != 1 ]; then would "$count image(s) of $repository${keep:+ (keeps the tag the runtime uses)}"; return 0; fi
  # batch-delete-image takes up to 100 images a call
  while [ -n "$ids" ]; do
    # shellcheck disable=SC2046
    awsr ecr batch-delete-image --repository-name "$repository" --image-ids $(printf '%s\n' "$ids" | head -100) >/dev/null || return 1
    ids=$(printf '%s\n' "$ids" | tail -n +101)
  done
  done_line "$count image(s) of $repository"
}

cleanup_runner_images() {
  local uri tag
  uri=$(stack_parameter "$CORE_STACK" RunnerImageUri)
  tag=${uri##*:}
  if [ -z "$uri" ] || [ "$tag" = "$uri" ]; then
    refuse "the runtime's image tag is unknown, so no image can be called unused"
    return 1
  fi
  delete_images cma-desk-runner "$tag"
}

# ---------------------------------------------------------------- core
cleanup_core() {
  local status bucket objects repository records edge
  status=$(stack_state "$CORE_STACK" "$AWS_REGION")
  if [ "$status" = "NONE" ]; then echo "$CORE_STACK: not there"; return 0; fi
  if [ "$status" = "UNKNOWN" ]; then refuse "CloudFormation could not be asked about stack $CORE_STACK"; return 1; fi
  our_stack "$CORE_STACK" "$AWS_REGION" || { refuse "stack $CORE_STACK does not carry the tag Project=cma-desk"; return 1; }
  bucket=$(stack_output "$CORE_STACK" BucketName)
  if [ -n "$bucket" ]; then
    our_name "$bucket" || { refuse "the data bucket's name does not start with cma-desk"; return 1; }
    objects=$(awsr s3api list-objects-v2 --bucket "$bucket" --query "length(Contents || \`[]\`)" --output text 2>/dev/null)
  fi

  if [ "$YES" != 1 ]; then
    [ -n "$bucket" ] && would "${objects:-0} object(s) of the data bucket (the first 1,000 are counted)"
    for repository in $REPOSITORIES; do delete_images "$repository"; done
    delete_stack "$CORE_STACK" "$AWS_REGION"
    return 0
  fi

  # what still depends on core must be gone first
  edge=$(stack_state "$EDGE_STACK" "$AWS_REGION")
  if [ "$edge" != "NONE" ]; then refuse "stack $EDGE_STACK still exists (or could not be asked about: $edge): run 'cleanup.sh edge --yes' first"; return 1; fi
  alb_lookup || { refuse "ELB could not be asked about ALB $WEB_ALB_NAME"; return 1; }
  if [ "$(namespace_state)" != "absent" ] || [ -n "$ALB_ARN" ]; then refuse "namespace $WEB_NAMESPACE or its ALB still exists (or the cluster could not be asked): run 'cleanup.sh web --yes' first"; return 1; fi
  if [ "$(parameter_state)" != "absent" ]; then refuse "the agent is not archived (or SSM could not be asked): run 'cleanup.sh agent --yes' first"; return 1; fi
  # the CLI prints one count per page; a failed scan prints none and the sum stays empty
  records=$(awsr dynamodb scan --table-name "$(stack_output "$CORE_STACK" TableName)" --select COUNT \
    --filter-expression "begins_with(sk, :p)" --expression-attribute-values '{":p":{"S":"sess#"}}' --query Count --output text 2>/dev/null \
    | awk '{ sum += $1; seen = 1 } END { if (seen) print sum }')
  if ! [[ "$records" =~ ^[0-9]+$ ]]; then refuse "the session records could not be counted, so they may still be there"; return 1; fi
  if [ "$records" != 0 ]; then refuse "the session table still records ${records} session(s): run 'cleanup.sh sessions --yes' first"; return 1; fi
  # the table holds the only pointer to each user's memory store: with the table gone the stores stay in CMA
  records=$(awsr dynamodb scan --table-name "$(stack_output "$CORE_STACK" TableName)" --select COUNT \
    --filter-expression "sk = :k" --expression-attribute-values '{":k":{"S":"memstore"}}' --query Count --output text 2>/dev/null \
    | awk '{ sum += $1; seen = 1 } END { if (seen) print sum }')
  if ! [[ "$records" =~ ^[0-9]+$ ]]; then refuse "the memory store records could not be counted, so they may still be there"; return 1; fi
  if [ "$records" != 0 ]; then refuse "the session table still records ${records} memory store(s): run 'cleanup.sh memory --yes' first"; return 1; fi

  if [ -n "$bucket" ]; then
    awsr s3 rm "s3://$bucket" --recursive --only-show-errors || return 1
    done_line "the objects of the data bucket"
  fi
  for repository in $REPOSITORIES; do delete_images "$repository" || return 1; done
  delete_stack "$CORE_STACK" "$AWS_REGION"
}

# ---------------------------------------------------------------- web search
cleanup_web_search() {
  delete_stack "$WEB_SEARCH_STACK" "$WEB_SEARCH_REGION"
}

main() {
  local target=${1:-} arg
  [ "$#" -gt 0 ] && shift
  for arg in "$@"; do
    case "$arg" in
      --yes) YES=1 ;;
      *) echo "unknown option: $arg" >&2; exit 2 ;;
    esac
  done
  load_env || exit 1

  local steps
  case "$target" in
    sessions|memory|agent|edge|web|core) steps=$target ;;
    runner-images) steps=runner_images ;;
    web-search) steps=web_search ;;
    all) steps="sessions memory agent edge web core web_search" ;;
    *) echo "usage: $0 <sessions|memory|agent|edge|web|runner-images|core|web-search|all> [--yes]" >&2; exit 2 ;;
  esac

  local step
  for step in $steps; do
    if ! "cleanup_$step"; then
      echo "stopped at '${step//_/-}'. Nothing after it was run." >&2
      exit 1
    fi
  done
  if [ "$YES" != 1 ]; then
    echo "Dry run: nothing was changed. Add --yes to delete."
  fi
}

main "$@"
