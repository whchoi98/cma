#!/usr/bin/env bash
# Read-only checks before anything is deployed. Every AWS and kubectl call is a describe/list/get.
#
#   scripts/preflight.sh                    one "- [PASS|FAIL|SKIP] ..." line per check, IDs masked
#   scripts/preflight.sh --emit-env         prints the export lines for infra/env.local.sh (checks go to stderr)
#   scripts/preflight.sh --allow-existing   after a deployment: skips the "nothing named cma-desk exists" check
#
# Exit code 1 when any check fails.
set -u
export AWS_PAGER=""

REGION="ap-northeast-2"
WEB_SEARCH_REGION="ap-northeast-1"
CLUSTER="icn-eks-01"
NODEPOOL="general"
SEOUL_MCP_NAME="seoul_opendata_mcp"
MODELS="global.anthropic.claude-opus-5-5 global.anthropic.claude-sonnet-5-5 global.anthropic.claude-haiku-5-5"

emit=0
allow_existing=0
for arg in "$@"; do
  case "$arg" in
    --emit-env) emit=1 ;;
    --allow-existing) allow_existing=1 ;;
    *) echo "usage: $0 [--emit-env] [--allow-existing]" >&2; exit 2 ;;
  esac
done

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
fails=0

say() { if [ "$emit" = 1 ]; then echo "$*" >&2; else echo "$*"; fi; }
pass() { say "- [PASS] $*"; }
fail() { say "- [FAIL] $*"; fails=$((fails + 1)); }
skip() { say "- [SKIP] $*"; }
# keeps the type prefix and the last four characters: "sg-…def0"
mask() { local v=$1; [ -n "$v" ] && printf '%s-…%s' "${v%%-*}" "${v: -4}"; }
awsr() { aws --region "$REGION" "$@"; }

say "# Preflight"
say ""
say "Run at $(date -u +%Y-%m-%dT%H:%M:%SZ). Read-only. IDs are masked."
say ""

# 1. caller is an IAM role session (CMA accepts role sessions only)
caller=$(awsr sts get-caller-identity --query Arn --output text 2>/dev/null)
case "$caller" in
  *:assumed-role/*) pass "caller is an IAM role session" ;;
  "") fail "caller identity could not be read" ;;
  *) fail "caller is not an IAM role session" ;;
esac

# 2. tools
for tool in node docker kubectl aws envsubst jq; do
  if command -v "$tool" >/dev/null 2>&1; then pass "tool: $tool"; else fail "tool missing: $tool"; fi
done
node_major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [ "$node_major" -ge 24 ]; then pass "node $node_major (24 or later)"; else fail "node $node_major is older than 24"; fi
if docker buildx version >/dev/null 2>&1; then pass "tool: docker buildx"; else fail "tool missing: docker buildx"; fi

# 3. kubectl context of the cluster
endpoint=$(awsr eks describe-cluster --name "$CLUSTER" --query cluster.endpoint --output text 2>/dev/null)
vpc_id=$(awsr eks describe-cluster --name "$CLUSTER" --query cluster.resourcesVpcConfig.vpcId --output text 2>/dev/null)
cluster_sg=$(awsr eks describe-cluster --name "$CLUSTER" --query cluster.resourcesVpcConfig.clusterSecurityGroupId --output text 2>/dev/null)
kube_context=$(kubectl config view -o json 2>/dev/null | jq -r --arg ep "$endpoint" --arg want "$CLUSTER" '
  (.clusters // []) as $cl
  | [ (.contexts // [])[]
      | . as $c
      | select(($cl[] | select(.name == $c.context.cluster) | .cluster.server) == $ep)
      | .name ]
  | (map(select(. == $want)) + .) | .[0] // empty')
if [ -n "$endpoint" ] && [ -n "$kube_context" ] && kubectl --context "$kube_context" get ns -o name >/dev/null 2>&1; then
  pass "kubectl context '$kube_context' points at $CLUSTER and lists namespaces"
else
  fail "no working kubectl context for $CLUSTER"
fi
k() { kubectl --context "$kube_context" "$@"; }

# default route of a subnet: prints igw | nat | other | none
default_route_kind() {
  local subnet=$1 route
  route=$(awsr ec2 describe-route-tables --filters "Name=association.subnet-id,Values=$subnet" --output json 2>/dev/null \
    | jq -r '.RouteTables[0].Routes[]? | select(.DestinationCidrBlock == "0.0.0.0/0") | (.GatewayId // .NatGatewayId // .TransitGatewayId // "other")' | head -1)
  if [ -z "$route" ]; then
    # no explicit association: the VPC main route table applies
    route=$(awsr ec2 describe-route-tables --filters "Name=vpc-id,Values=$vpc_id" "Name=association.main,Values=true" --output json 2>/dev/null \
      | jq -r '.RouteTables[0].Routes[]? | select(.DestinationCidrBlock == "0.0.0.0/0") | (.GatewayId // .NatGatewayId // .TransitGatewayId // "other")' | head -1)
  fi
  case "$route" in
    igw-*) echo igw ;;
    nat-*) echo nat ;;
    "") echo none ;;
    *) echo other ;;
  esac
}

# 4. nodes of the node pool sit in private subnets
node_azs=""
instances=$(k get nodes -l "karpenter.sh/nodepool=$NODEPOOL" -o json 2>/dev/null | jq -r '.items[].spec.providerID | split("/") | .[-1]' | tr '\n' ' ')
if [ -z "${instances// /}" ]; then
  fail "node pool '$NODEPOOL' has no nodes to check"
else
  # shellcheck disable=SC2086
  node_info=$(awsr ec2 describe-instances --instance-ids $instances --output json 2>/dev/null \
    | jq -r '.Reservations[].Instances[] | "\(.SubnetId) \(.Placement.AvailabilityZone)"' | sort -u)
  public_nodes=0
  count=0
  while read -r subnet az; do
    [ -n "$subnet" ] || continue
    count=$((count + 1))
    node_azs="$node_azs $az"
    [ "$(default_route_kind "$subnet")" = igw ] && public_nodes=$((public_nodes + 1))
  done <<< "$node_info"
  if [ "$count" -gt 0 ] && [ "$public_nodes" = 0 ]; then
    pass "node pool '$NODEPOOL': $count node subnet(s), none routes 0.0.0.0/0 to an internet gateway"
  else
    fail "node pool '$NODEPOOL': $public_nodes of $count node subnet(s) route to an internet gateway"
  fi
fi

# 5. private subnets tagged for internal load balancers
alb_subnets=""
elb_info=$(awsr ec2 describe-subnets --filters "Name=vpc-id,Values=$vpc_id" "Name=tag:kubernetes.io/role/internal-elb,Values=1" --output json 2>/dev/null \
  | jq -r '.Subnets[] | "\(.SubnetId) \(.AvailabilityZone)"' | sort -k2)
elb_count=0
elb_public=0
elb_azs=""
# The ALB takes one tagged subnet in every AZ, not only the AZs that have a node now:
# Karpenter starts nodes in any AZ of the node pool, and a Pod in an AZ the ALB does not
# cover gets no traffic.
while read -r subnet az; do
  [ -n "$subnet" ] || continue
  elb_count=$((elb_count + 1))
  [ "$(default_route_kind "$subnet")" = igw ] && elb_public=$((elb_public + 1))
  case " $elb_azs " in
    *" $az "*) ;;
    *) elb_azs="$elb_azs $az"; alb_subnets="$alb_subnets,$subnet" ;;
  esac
done <<< "$elb_info"
alb_subnets=${alb_subnets#,}
if [ "$elb_count" -ge 2 ] && [ "$elb_public" = 0 ]; then
  pass "$elb_count private subnets carry the internal-elb tag"
else
  fail "internal-elb subnets: $elb_count found, $elb_public of them public (need two or more, all private)"
fi
uncovered=""
for az in $node_azs; do
  case " $elb_azs " in *" $az "*) ;; *) uncovered="$uncovered $az" ;; esac
done
if [ -z "$uncovered" ]; then
  pass "the ALB subnets cover $(echo "$elb_azs" | wc -w) AZs, every AZ that has a node of the node pool among them"
else
  fail "nodes of the node pool run in AZs without an internal-elb subnet:$uncovered"
fi

# 6. CloudFront VPC origin service security group
vpc_origin_sg=$(awsr ec2 describe-security-groups --filters "Name=vpc-id,Values=$vpc_id" "Name=group-name,Values=CloudFront-VPCOrigins-Service-SG" --output json 2>/dev/null | jq -r '.SecurityGroups[0].GroupId // empty')
if [ -n "$vpc_origin_sg" ]; then pass "CloudFront-VPCOrigins-Service-SG exists ($(mask "$vpc_origin_sg"))"; else fail "CloudFront-VPCOrigins-Service-SG not found in the cluster VPC"; fi

# 7. cluster security group lets the load balancer controller's shared backend group reach port 8080
backend_sg=$(awsr ec2 describe-security-groups --filters "Name=vpc-id,Values=$vpc_id" "Name=tag:elbv2.k8s.aws/resource,Values=backend-sg" "Name=tag:elbv2.k8s.aws/cluster,Values=$CLUSTER" --output json 2>/dev/null | jq -r '.SecurityGroups[0].GroupId // empty')
allowed=$(awsr ec2 describe-security-groups --group-ids "$cluster_sg" --output json 2>/dev/null | jq -r --arg sg "$backend_sg" '
  [ .SecurityGroups[0].IpPermissions[]
    | select(any(.UserIdGroupPairs[]?; .GroupId == $sg))
    | select(.IpProtocol == "-1" or ((.FromPort // 0) <= 8080 and (.ToPort // 0) >= 8080)) ] | length')
if [ -n "$backend_sg" ] && [ "${allowed:-0}" -gt 0 ]; then
  pass "cluster security group allows the shared backend group ($(mask "$backend_sg")) on port 8080"
else
  fail "cluster security group does not allow the load balancer controller backend group on port 8080"
fi

# 8. inference profiles
for model in $MODELS; do
  status=$(awsr bedrock get-inference-profile --inference-profile-identifier "$model" --query status --output text 2>/dev/null)
  if [ "$status" = "ACTIVE" ]; then pass "inference profile $model is ACTIVE"; else fail "inference profile $model: ${status:-not found}"; fi
done

# 9. Seoul MCP runtime. The query never selects the environment variables (they hold API keys).
runtime_id=$(awsr bedrock-agentcore-control list-agent-runtimes --output json 2>/dev/null | jq -r --arg n "$SEOUL_MCP_NAME" '.agentRuntimes[] | select(.agentRuntimeName == $n) | .agentRuntimeId' | head -1)
if [ -z "$runtime_id" ]; then
  fail "runtime $SEOUL_MCP_NAME not found"
else
  runtime=$(awsr bedrock-agentcore-control get-agent-runtime --agent-runtime-id "$runtime_id" \
    --query '{status:status,auth:authorizerConfiguration,protocol:protocolConfiguration.serverProtocol}' --output json 2>/dev/null)
  r_status=$(jq -r '.status // empty' <<< "$runtime")
  r_auth=$(jq -r 'if .auth == null then "none" else "set" end' <<< "$runtime")
  r_proto=$(jq -r '.protocol // empty' <<< "$runtime")
  if [ "$r_status" = "READY" ] && [ "$r_auth" = "none" ] && [ "$r_proto" = "MCP" ]; then
    pass "runtime $SEOUL_MCP_NAME ($(mask "$runtime_id")) is READY, protocol MCP, no authorizer (IAM-signed calls)"
  else
    fail "runtime $SEOUL_MCP_NAME: status ${r_status:-unknown}, protocol ${r_proto:-unknown}, authorizer $r_auth"
  fi
fi

# 10. CMA endpoint in Seoul. Needs the SDK, which Task 7 installs.
if [ -d "$root/web/node_modules/@anthropic-ai/bedrock-sdk" ] && [ -f "$root/scripts/spike/01-sdk.mjs" ]; then
  if (cd "$root" && AWS_REGION="$REGION" node scripts/spike/01-sdk.mjs --ping >/dev/null 2>&1); then
    pass "CMA endpoint in $REGION answers the agent list call"
  else
    fail "CMA endpoint in $REGION did not answer the agent list call"
  fi
else
  skip "CMA endpoint check (the SDK is installed in Task 7)"
fi

# 11. AgentCore control plane in the web search region
if aws --region "$WEB_SEARCH_REGION" bedrock-agentcore-control list-gateways --max-results 1 >/dev/null 2>&1; then
  pass "AgentCore gateways can be listed in $WEB_SEARCH_REGION"
else
  fail "AgentCore gateways cannot be listed in $WEB_SEARCH_REGION"
fi

# 12. nothing named cma-desk exists yet
if [ "$allow_existing" = 1 ]; then
  skip "existing cma-desk resources (--allow-existing)"
else
  existing=""
  for region in "$REGION" "$WEB_SEARCH_REGION"; do
    stacks=$(aws --region "$region" cloudformation list-stacks --output json 2>/dev/null | jq -r '.StackSummaries[] | select(.StackName | startswith("cma-desk")) | select(.StackStatus != "DELETE_COMPLETE") | .StackName' | tr '\n' ' ')
    gateways=$(aws --region "$region" bedrock-agentcore-control list-gateways --output json 2>/dev/null | jq -r '.items[] | select(.name | startswith("cma-desk")) | .name' | tr '\n' ' ')
    existing="$existing$stacks$gateways"
  done
  runtimes=$(awsr bedrock-agentcore-control list-agent-runtimes --output json 2>/dev/null | jq -r '.agentRuntimes[] | select(.agentRuntimeName | startswith("cma_desk")) | .agentRuntimeName' | tr '\n' ' ')
  namespace=$(k get ns cma-desk -o name 2>/dev/null)
  existing="$existing$runtimes$namespace"
  if [ -z "${existing// /}" ]; then
    pass "no stack, runtime, gateway or namespace named cma-desk exists yet"
  else
    fail "already exists: $existing"
  fi
fi

say ""
if [ "$fails" = 0 ]; then say "Result: all checks passed."; else say "Result: $fails check(s) failed."; fi

if [ "$emit" = 1 ]; then
  cat <<EOF
# Written by scripts/preflight.sh --emit-env. Real values: never commit this file.
export AWS_REGION="$REGION"
export WEB_SEARCH_REGION="$WEB_SEARCH_REGION"
export CLUSTER_NAME="$CLUSTER"
export KUBE_CONTEXT="$kube_context"
export VPC_ID="$vpc_id"
export ALB_SUBNET_IDS="$alb_subnets"
export VPC_ORIGIN_SG_ID="$vpc_origin_sg"
export CLUSTER_SG_ID="$cluster_sg"
export ALB_BACKEND_SG_ID="$backend_sg"
export SEOUL_MCP_RUNTIME_ID="$runtime_id"
EOF
fi

[ "$fails" = 0 ]
