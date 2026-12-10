#!/usr/bin/env bash
# Step-by-step deployment of CMA Desk.
#
#   scripts/deploy.sh <core|web-search|runner|skills|agent|web|edge|callback|rotate-origin|status> [--dry-run]
#
# --dry-run creates a change set, prints what would change, and deletes the change set.
# Real values come from infra/env.local.sh (written by scripts/preflight.sh --emit-env).
#
# Other scripts source this file for stack_output and the names below; sourcing runs nothing.

CMA_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
CORE_STACK="cma-desk-core"
WEB_SEARCH_STACK="cma-desk-web-search"
EDGE_STACK="cma-desk-edge"
export AWS_PAGER=""

load_env() {
  if [ ! -f "$CMA_ROOT/infra/env.local.sh" ]; then
    echo "infra/env.local.sh is missing. Run: scripts/preflight.sh --emit-env > infra/env.local.sh" >&2
    return 1
  fi
  # shellcheck disable=SC1091
  . "$CMA_ROOT/infra/env.local.sh"
}

# stack_output <stack> <key> [region] -> the output value, or nothing when the key is absent
stack_output() {
  local value
  value=$(aws cloudformation describe-stacks --region "${3:-$AWS_REGION}" --stack-name "$1" \
    --query "Stacks[0].Outputs[?OutputKey=='$2'].OutputValue | [0]" --output text 2>/dev/null)
  [ "$value" = "None" ] && value=""
  printf '%s' "$value"
}

# stack_status <stack> [region] -> the stack status, or NONE
stack_status() {
  local status
  status=$(aws cloudformation describe-stacks --region "${2:-$AWS_REGION}" --stack-name "$1" \
    --query "Stacks[0].StackStatus" --output text 2>/dev/null)
  printf '%s' "${status:-NONE}"
}

# print_failures <stack> <region>: the reasons of the failed resources, newest first
print_failures() {
  aws cloudformation describe-stack-events --region "$2" --stack-name "$1" --output json 2>/dev/null \
    | jq -r '[.StackEvents[] | select(.ResourceStatus | test("FAILED"))][0:8][] | "  \(.LogicalResourceId): \(.ResourceStatusReason // "")"'
}

# deploy_stack <stack> <template> <region> [Key=Value ...]
# Honors DRY_RUN=1. Never deletes a stack: a failed create keeps what it made (--disable-rollback)
# so the template can be fixed and deployed again.
deploy_stack() {
  local stack=$1 template=$2 region=$3
  shift 3
  local status
  status=$(stack_status "$stack" "$region")
  case "$status" in
    ROLLBACK_COMPLETE|DELETE_FAILED|*_IN_PROGRESS)
      if [ "$status" != "REVIEW_IN_PROGRESS" ]; then
        echo "$stack is $status. Nothing was changed; look at it before deploying again." >&2
        return 1
      fi ;;
  esac

  local params=()
  [ "$#" -gt 0 ] && params=(--parameter-overrides "$@")

  if [ "${DRY_RUN:-0}" = 1 ]; then
    local kind=UPDATE name="dry-run-$(date +%s)"
    case "$status" in NONE|REVIEW_IN_PROGRESS) kind=CREATE ;; esac
    local cli_params=()
    local pair
    for pair in "$@"; do cli_params+=("ParameterKey=${pair%%=*},ParameterValue=${pair#*=}"); done
    if [ "$kind" = UPDATE ]; then
      # keep the values of the parameters this call does not name
      local existing
      existing=$(aws cloudformation describe-stacks --region "$region" --stack-name "$stack" --query "Stacks[0].Parameters[].ParameterKey" --output text)
      local key
      for key in $existing; do
        case " $* " in *" $key="*) ;; *) cli_params+=("ParameterKey=$key,UsePreviousValue=true") ;; esac
      done
    fi
    aws cloudformation create-change-set --region "$region" --stack-name "$stack" --change-set-name "$name" \
      --change-set-type "$kind" --template-body "file://$template" --capabilities CAPABILITY_NAMED_IAM \
      --tags Key=Project,Value=cma-desk ${cli_params[@]:+--parameters "${cli_params[@]}"} >/dev/null || return 1
    if aws cloudformation wait change-set-create-complete --region "$region" --stack-name "$stack" --change-set-name "$name" 2>/dev/null; then
      echo "Change set for $stack ($kind):"
      aws cloudformation describe-change-set --region "$region" --stack-name "$stack" --change-set-name "$name" --output json \
        | jq -r '.Changes[].ResourceChange | "  \(.Action)\t\(.LogicalResourceId)\t\(.ResourceType)\(if .Replacement == "True" then "\t(replacement)" else "" end)"'
    else
      echo "Change set for $stack: $(aws cloudformation describe-change-set --region "$region" --stack-name "$stack" --change-set-name "$name" --query StatusReason --output text)"
    fi
    aws cloudformation delete-change-set --region "$region" --stack-name "$stack" --change-set-name "$name" >/dev/null
    echo "Dry run: the change set was deleted and nothing was deployed."
    return 0
  fi

  if aws cloudformation deploy --region "$region" --stack-name "$stack" --template-file "$template" \
      --capabilities CAPABILITY_NAMED_IAM --no-fail-on-empty-changeset --disable-rollback \
      --tags Project=cma-desk "${params[@]}"; then
    echo "$stack: $(stack_status "$stack" "$region")"
  else
    echo "$stack: $(stack_status "$stack" "$region"). Failed resources:" >&2
    print_failures "$stack" "$region" >&2
    return 1
  fi
}

cmd_core() {
  deploy_stack "$CORE_STACK" "$CMA_ROOT/infra/core.yaml" "$AWS_REGION" \
    "VpcId=$VPC_ID" \
    "VpcOriginSecurityGroupId=$VPC_ORIGIN_SG_ID" \
    "ClusterSecurityGroupId=$CLUSTER_SG_ID" \
    "ClusterName=$CLUSTER_NAME" \
    "SeoulMcpRuntimeId=$SEOUL_MCP_RUNTIME_ID" \
    "WebSearchRegion=$WEB_SEARCH_REGION" \
    "$@"
}

cmd_web_search() {
  deploy_stack "$WEB_SEARCH_STACK" "$CMA_ROOT/infra/web-search.yaml" "$WEB_SEARCH_REGION"
}

# wait_runtime_ready <runtime-arn>: polls until the runtime is READY (a V2 runtime takes minutes)
wait_runtime_ready() {
  local id=${1##*/} status="" i
  for i in $(seq 1 60); do
    status=$(aws bedrock-agentcore-control get-agent-runtime --region "$AWS_REGION" --agent-runtime-id "$id" --query status --output text 2>/dev/null)
    case "$status" in
      READY) echo "runtime cma_desk_runner: READY"; return 0 ;;
      *FAILED*) echo "runtime cma_desk_runner: $status" >&2; return 1 ;;
    esac
    sleep 10
  done
  echo "runtime cma_desk_runner: still ${status:-unknown} after 10 minutes" >&2
  return 1
}

# Builds and pushes the tool runner image, then deploys core with it, which creates the runtime.
cmd_runner() {
  local repository image
  repository=$(stack_output "$CORE_STACK" RunnerRepositoryUri)
  if [ -z "$repository" ]; then echo "deploy core first: RunnerRepositoryUri is missing" >&2; return 1; fi
  if [ "${DRY_RUN:-0}" = 1 ]; then
    image=$("$CMA_ROOT/runner/build.sh" "$repository" | tail -1)
  else
    image=$("$CMA_ROOT/runner/build.sh" "$repository" --push | tail -1)
  fi
  echo "image tag: ${image##*:}"
  cmd_core "RunnerImageUri=$image"
  [ "${DRY_RUN:-0}" = 1 ] && return 0
  wait_runtime_ready "$(stack_output "$CORE_STACK" RuntimeArn)"
}

# Uploads skills/ to the data bucket. Sessions started afterwards read the new files.
cmd_skills() {
  local bucket dry=()
  bucket=$(stack_output "$CORE_STACK" BucketName)
  if [ -z "$bucket" ]; then echo "deploy core first: BucketName is missing" >&2; return 1; fi
  [ "${DRY_RUN:-0}" = 1 ] && dry=(--dryrun)
  aws s3 sync "$CMA_ROOT/skills/" "s3://$bucket/skills/" --region "$AWS_REGION" --delete --no-progress \
    --exclude 'tests/*' --exclude '*/__pycache__/*' --exclude '*.pyc' "${dry[@]}" \
    | sed -E "s#s3://$bucket/#s3://<bucket>/#g; s#$CMA_ROOT/##g"
}

# Exports the stack outputs the Node.js scripts (agent sync, verification scripts) read.
export_cma_env() {
  export AWS_REGION
  CMA_RUNTIME_ARN=$(stack_output "$CORE_STACK" RuntimeArn)
  CMA_SESSION_ROLE_ARN=$(stack_output "$CORE_STACK" SessionRoleArn)
  CMA_SEOUL_GATEWAY_ARN=$(stack_output "$CORE_STACK" SeoulGatewayArn)
  CMA_WEB_GATEWAY_ARN=$(stack_output "$WEB_SEARCH_STACK" GatewayArn "$WEB_SEARCH_REGION")
  CMA_BUCKET=$(stack_output "$CORE_STACK" BucketName)
  export CMA_RUNTIME_ARN CMA_SESSION_ROLE_ARN CMA_SEOUL_GATEWAY_ARN CMA_WEB_GATEWAY_ARN CMA_BUCKET
  # The SDK prefers this token over SigV4; CMA needs the role session.
  unset AWS_BEARER_TOKEN_BEDROCK
}

# Creates the CMA agent, or updates it, and stores its ID in SSM.
cmd_agent() {
  export_cma_env
  if [ "$DRY_RUN" = 1 ]; then
    echo "dry run: would create or update the agent 'cma-desk' and write /cma-desk/agent-id"
    return 0
  fi
  node "$CMA_ROOT/agent/sync.mjs"
}

# The variables infra/k8s/web.yaml takes. envsubst replaces these and nothing else.
WEB_VARS='${IMAGE} ${TABLE_NAME} ${BUCKET_NAME} ${RUNTIME_ARN} ${COGNITO_DOMAIN} ${COGNITO_CLIENT_ID} ${COGNITO_USER_POOL_ID} ${COOKIE_KEY_SECRET_ID} ${PUBLIC_BASE_URL} ${ALB_SUBNET_IDS} ${ALB_SG_ID} ${ALB_BACKEND_SG_ID} ${ORIGIN_VERIFY_VALUES}'
WEB_NAMESPACE="cma-desk"
WEB_ALB_NAME="cma-desk-icn-private"

kube() { kubectl --context "$KUBE_CONTEXT" "$@"; }

# stack_parameter <stack> <key> -> the value the stack was last deployed with, or nothing
stack_parameter() {
  local value
  value=$(aws cloudformation describe-stacks --region "$AWS_REGION" --stack-name "$1" \
    --query "Stacks[0].Parameters[?ParameterKey=='$2'].ParameterValue | [0]" --output text 2>/dev/null)
  [ "$value" = "None" ] && value=""
  printf '%s' "$value"
}

# push_web_image <repository-uri> <tag>: builds web/ and pushes it, unless the repository
# already holds the tag (its tags are immutable).
push_web_image() {
  local repository=$1 tag=$2
  local registry=${repository%%/*} name=${repository#*/}
  if aws ecr describe-images --region "$AWS_REGION" --repository-name "$name" --image-ids "imageTag=$tag" >/dev/null 2>&1; then
    echo "image tag $tag is already in the repository; not building again"
    return 0
  fi
  docker buildx build --builder default --platform linux/arm64 --load -t "$repository:$tag" "$CMA_ROOT/web" >&2
  aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "$registry" >&2
  docker push "$repository:$tag" >&2
  echo "pushed image tag $tag"
}

# origin_verify_version <secret>: the version ID of the secret's current value
origin_verify_version() {
  aws secretsmanager describe-secret --region "$AWS_REGION" --secret-id "$1" --output json 2>/dev/null \
    | jq -r '.VersionIdsToStages // {} | to_entries[] | select(.value | index("AWSCURRENT")) | .key'
}

# origin_verify_value <secret> [version-id]: the value, the current one without an ID.
# Letters and digits only, because it goes into JSON inside a YAML string.
origin_verify_value() {
  local value
  value=$(aws secretsmanager get-secret-value --region "$AWS_REGION" --secret-id "$1" \
    ${2:+--version-id "$2"} --query SecretString --output text 2>/dev/null)
  if ! [[ "$value" =~ ^[A-Za-z0-9]{32,}$ ]]; then
    echo "the origin-verify secret could not be read or has an unexpected form" >&2
    return 1
  fi
  printf '%s' "$value"
}

# Prints infra/k8s/web.yaml with its variables filled. The text holds the origin-verify
# value: pipe it to kubectl, never to a file or the terminal.
#
# The ALB accepts the secret's current value. While CloudFront still sends an older one
# (the edge stack names the version it sends), the ALB accepts that one as well, so
# replacing the value never refuses a request: see cmd_rotate_origin.
web_manifest() {
  local secret current sent older values public_url
  secret=$(stack_output "$CORE_STACK" OriginVerifySecretArn)
  current=$(origin_verify_value "$secret") || return 1
  values="\"$current\""
  sent=$(stack_parameter "$EDGE_STACK" OriginVerifyVersion)
  if [ -n "$sent" ] && [ "$sent" != "$(origin_verify_version "$secret")" ]; then
    older=$(origin_verify_value "$secret" "$sent") || return 1
    values="$values,\"$older\""
    echo "the ALB also accepts the value CloudFront sends now, until the edge stack is deployed" >&2
  fi
  # the address the Cognito client allows; until the edge stack exists there is none
  public_url=$(stack_parameter "$CORE_STACK" PublicBaseUrl)
  IMAGE=$1 \
  TABLE_NAME=$(stack_output "$CORE_STACK" TableName) \
  BUCKET_NAME=$(stack_output "$CORE_STACK" BucketName) \
  RUNTIME_ARN=$(stack_output "$CORE_STACK" RuntimeArn) \
  COGNITO_DOMAIN=$(stack_output "$CORE_STACK" CognitoDomain) \
  COGNITO_CLIENT_ID=$(stack_output "$CORE_STACK" UserPoolClientId) \
  COGNITO_USER_POOL_ID=$(stack_output "$CORE_STACK" UserPoolId) \
  COOKIE_KEY_SECRET_ID=$(stack_output "$CORE_STACK" CookieKeySecretArn) \
  PUBLIC_BASE_URL=${public_url:-https://pending.invalid} \
  ALB_SUBNET_IDS=$ALB_SUBNET_IDS \
  ALB_SG_ID=$(stack_output "$CORE_STACK" AlbSecurityGroupId) \
  ALB_BACKEND_SG_ID=$ALB_BACKEND_SG_ID \
  ORIGIN_VERIFY_VALUES=$values \
    envsubst "$WEB_VARS" < "$CMA_ROOT/infra/k8s/web.yaml"
}

# Builds and pushes the web image, applies the manifest and waits for the Pods and the ALB.
# The image tag is the short hash of the last commit that changed web/, so a deploy that
# changes only settings uses the image the repository already has.
cmd_web() {
  local repository tag image key
  for key in WebRepositoryUri TableName BucketName RuntimeArn CognitoDomain UserPoolClientId UserPoolId CookieKeySecretArn AlbSecurityGroupId OriginVerifySecretArn; do
    if [ -z "$(stack_output "$CORE_STACK" "$key")" ]; then echo "deploy core and runner first: $key is missing" >&2; return 1; fi
  done
  repository=$(stack_output "$CORE_STACK" WebRepositoryUri)
  tag=$(git -C "$CMA_ROOT" log -1 --format=%h -- web)
  image="$repository:$tag"

  if [ "${DRY_RUN:-0}" = 1 ]; then
    echo "dry run: image tag $tag is not built or pushed"
    if kube get namespace "$WEB_NAMESPACE" >/dev/null 2>&1; then
      web_manifest "$image" | kube apply --dry-run=server -f -
    else
      # The server cannot try objects in a namespace that does not exist yet. It tries the
      # Namespace; the rest is checked here against the cluster's schema.
      echo "namespace $WEB_NAMESPACE does not exist yet: server dry run for the Namespace, strict client validation for the rest"
      kube create namespace "$WEB_NAMESPACE" --dry-run=server
      web_manifest "$image" | kube apply --dry-run=client --validate=strict -f -
    fi
    return 0
  fi

  if [ -n "$(git -C "$CMA_ROOT" status --porcelain -- web)" ]; then
    echo "web/ has uncommitted changes. The image tag names a commit, so commit first." >&2
    return 1
  fi
  push_web_image "$repository" "$tag"
  web_manifest "$image" | kube apply -f -
  kube -n "$WEB_NAMESPACE" rollout status deployment/cma-desk-web --timeout=300s

  local address="" i
  for i in $(seq 1 36); do
    address=$(kube -n "$WEB_NAMESPACE" get ingress cma-desk-web -o jsonpath='{.status.loadBalancer.ingress[0].hostname}' 2>/dev/null)
    [ -n "$address" ] && break
    sleep 5
  done
  if [ -z "$address" ]; then echo "the Ingress has no ALB address after 3 minutes" >&2; return 1; fi
  echo "pods running: $(kube -n "$WEB_NAMESPACE" get pods -l app.kubernetes.io/name=cma-desk-web --field-selector=status.phase=Running -o name | wc -l)"
  echo "ALB address: ${address%%-*}-$WEB_ALB_NAME-….${address#*.}"
}

# Creates the CloudFront distribution and the VPC origin in front of the internal ALB.
cmd_edge() {
  local alb arn dns secret version
  alb=$(aws elbv2 describe-load-balancers --region "$AWS_REGION" --names "$WEB_ALB_NAME" --output json 2>/dev/null)
  arn=$(echo "$alb" | jq -r '.LoadBalancers[0].LoadBalancerArn // empty')
  dns=$(echo "$alb" | jq -r '.LoadBalancers[0].DNSName // empty')
  if [ -z "$arn" ] || [ -z "$dns" ]; then echo "deploy web first: the ALB $WEB_ALB_NAME does not exist" >&2; return 1; fi
  secret=$(stack_output "$CORE_STACK" OriginVerifySecretArn)
  if [ -z "$secret" ]; then echo "deploy core first: OriginVerifySecretArn is missing" >&2; return 1; fi
  version=$(origin_verify_version "$secret")
  if [ -z "$version" ]; then echo "the origin-verify secret has no current version" >&2; return 1; fi
  deploy_stack "$EDGE_STACK" "$CMA_ROOT/infra/edge.yaml" "$AWS_REGION" \
    "AlbArn=$arn" "AlbDnsName=$dns" "OriginVerifySecretArn=$secret" "OriginVerifyVersion=$version"
}

# Replaces the origin-verify value without refusing a request:
#   1. a new random value becomes the secret's current value (it is never printed)
#   2. web: the ALB accepts the new value and the one CloudFront still sends
#   3. edge: CloudFront sends the new value (the stack waits until every edge location has it)
#   4. web: the ALB accepts the new value only
# If a step fails, run the remaining steps by hand (deploy.sh web, edge, web) in this order.
cmd_rotate_origin() {
  local secret sent
  secret=$(stack_output "$CORE_STACK" OriginVerifySecretArn)
  if [ -z "$secret" ]; then echo "deploy core first: OriginVerifySecretArn is missing" >&2; return 1; fi
  sent=$(stack_parameter "$EDGE_STACK" OriginVerifyVersion)
  if [ -z "$sent" ]; then
    echo "deploy edge first: the edge stack does not name the secret version CloudFront sends" >&2
    return 1
  fi
  if [ "${DRY_RUN:-0}" = 1 ]; then
    echo "dry run: would write a new origin-verify value, then deploy web, edge and web"
    return 0
  fi
  if [ "$sent" != "$(origin_verify_version "$secret")" ]; then
    echo "a replacement is under way (CloudFront sends an older value): continuing with web, edge, web"
  else
    # get-random-password ends its text output with a line break; the value must not have one
    aws secretsmanager get-random-password --region "$AWS_REGION" --exclude-punctuation --password-length 48 \
        --query RandomPassword --output text | tr -d '\n' \
      | aws secretsmanager put-secret-value --region "$AWS_REGION" --secret-id "$secret" \
          --secret-string file:///dev/stdin >/dev/null || return 1
    echo "the secret has a new value"
  fi
  cmd_web || return 1
  cmd_edge || return 1
  cmd_web
}

# Tells Cognito and the web server the CloudFront address: deploys core with PublicBaseUrl,
# then the web server, whose PUBLIC_BASE_URL is read from that parameter.
cmd_callback() {
  local domain
  domain=$(stack_output "$EDGE_STACK" DistributionDomainName)
  if [ -z "$domain" ]; then echo "deploy edge first: DistributionDomainName is missing" >&2; return 1; fi
  cmd_core "PublicBaseUrl=https://$domain"
  if [ "${DRY_RUN:-0}" = 1 ]; then
    echo "dry run: the web server would be deployed again with the CloudFront address"
    return 0
  fi
  cmd_web
}

cmd_status() {
  printf '%-22s %-16s %s\n' "$CORE_STACK" "$AWS_REGION" "$(stack_status "$CORE_STACK" "$AWS_REGION")"
  printf '%-22s %-16s %s\n' "$WEB_SEARCH_STACK" "$WEB_SEARCH_REGION" "$(stack_status "$WEB_SEARCH_STACK" "$WEB_SEARCH_REGION")"
  printf '%-22s %-16s %s\n' "$EDGE_STACK" "$AWS_REGION" "$(stack_status "$EDGE_STACK" "$AWS_REGION")"
}

main() {
  set -euo pipefail
  local command=${1:-}
  [ "$#" -gt 0 ] && shift
  DRY_RUN=0
  local arg
  for arg in "$@"; do
    case "$arg" in
      --dry-run) DRY_RUN=1 ;;
      *) echo "unknown option: $arg" >&2; exit 2 ;;
    esac
  done
  export DRY_RUN
  load_env

  case "$command" in
    core) cmd_core ;;
    web-search) cmd_web_search ;;
    runner) cmd_runner ;;
    skills) cmd_skills ;;
    status) cmd_status ;;
    agent) cmd_agent ;;
    web) cmd_web ;;
    edge) cmd_edge ;;
    callback) cmd_callback ;;
    rotate-origin) cmd_rotate_origin ;;
    *)
      echo "usage: $0 <core|web-search|runner|skills|agent|web|edge|callback|rotate-origin|status> [--dry-run]" >&2; exit 2 ;;
  esac
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
