#!/usr/bin/env bash
# Checks the deployed web server: the Pods, the internal ALB and the path between them.
# Read-only, except one request sent from inside a Pod. IDs are masked.
set -u
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/deploy.sh"
load_env || exit 1

fails=0
pass() { echo "- [PASS] $*"; }
fail() { echo "- [FAIL] $*"; fails=$((fails + 1)); }
tail4() { printf '…%s' "${1: -4}"; }
awsr() { aws --region "$AWS_REGION" "$@"; }

# default route of a subnet: prints igw | nat | other | none (the same rule as preflight.sh)
default_route_kind() {
  local subnet=$1 route query
  query='.RouteTables[0].Routes[]? | select(.DestinationCidrBlock == "0.0.0.0/0") | (.GatewayId // .NatGatewayId // .TransitGatewayId // "other")'
  route=$(awsr ec2 describe-route-tables --filters "Name=association.subnet-id,Values=$subnet" --output json 2>/dev/null | jq -r "$query" | head -1)
  if [ -z "$route" ]; then
    # no explicit association: the VPC main route table applies
    route=$(awsr ec2 describe-route-tables --filters "Name=vpc-id,Values=$VPC_ID" "Name=association.main,Values=true" --output json 2>/dev/null | jq -r "$query" | head -1)
  fi
  case "$route" in
    igw-*) echo igw ;;
    nat-*) echo nat ;;
    "") echo none ;;
    *) echo other ;;
  esac
}

echo "# cma-desk web"
echo ""
echo "Run at $(date -u +%Y-%m-%dT%H:%M:%SZ)."
echo ""

# 1. the Pods run, and their nodes sit in subnets without a route to an internet gateway
pods=$(kube -n "$WEB_NAMESPACE" get pods -l app.kubernetes.io/name=cma-desk-web -o json 2>/dev/null)
running=$(echo "$pods" | jq -r '[.items[] | select(.status.phase == "Running" and ([.status.containerStatuses[]?.ready] | all))] | length')
if [ "${running:-0}" -ge 2 ]; then pass "$running Pods are Running and ready"; else fail "${running:-0} Pods are Running and ready (need 2)"; fi

# 1b. a Pod that is told to stop keeps serving while the ALB takes its target out, and a new
#     Pod counts as ready only once the ALB calls its target healthy
live=$(echo "$pods" | jq -r '[.items[] | select(.metadata.deletionTimestamp == null)] | length')
waits=$(echo "$pods" | jq -r '[.items[] | select(.metadata.deletionTimestamp == null)
  | (.spec.terminationGracePeriodSeconds // 30) as $grace
  | ([.spec.containers[] | select(.name == "web") | .lifecycle.preStop.sleep.seconds // 0] | first // 0) as $wait
  | select($wait >= 15 and $wait < $grace)] | length')
gated=$(echo "$pods" | jq -r '[.items[] | select(.metadata.deletionTimestamp == null)
  | select([.spec.readinessGates[]?.conditionType | select(startswith("target-health.elbv2.k8s.aws/"))] | length > 0)
  | select([.status.conditions[]? | select(.type | startswith("target-health.elbv2.k8s.aws/")) | .status] | (length > 0 and all(. == "True")))] | length')
if [ "${live:-0}" -ge 2 ] && [ "$waits" = "$live" ] && [ "$gated" = "$live" ]; then
  pass "every Pod waits before it stops and is held back until its ALB target is healthy"
else
  fail "of ${live:-0} Pods, ${waits:-0} wait 15 seconds or more before they stop and ${gated:-0} have a readiness gate the ALB has passed"
fi

nodes=$(echo "$pods" | jq -r '.items[].spec.nodeName' | sort -u)
pod_zones=""
instances=""
for node in $nodes; do
  instances="$instances $(kube get node "$node" -o jsonpath='{.spec.providerID}' 2>/dev/null | awk -F/ '{print $NF}')"
done
if [ -z "${instances// /}" ]; then
  fail "the nodes of the Pods could not be read"
else
  # shellcheck disable=SC2086
  node_info=$(awsr ec2 describe-instances --instance-ids $instances --output json 2>/dev/null \
    | jq -r '.Reservations[].Instances[] | "\(.SubnetId) \(.Placement.AvailabilityZone)"' | sort -u)
  count=0
  public=0
  zones=""
  while read -r subnet zone; do
    [ -n "$subnet" ] || continue
    count=$((count + 1))
    zones="$zones $zone"
    [ "$(default_route_kind "$subnet")" = igw ] && public=$((public + 1))
  done <<< "$node_info"
  pod_zones=$(echo "$zones" | tr ' ' '\n' | sort -u | grep . | tr '\n' ' ')
  if [ "$count" -gt 0 ] && [ "$public" = 0 ]; then
    pass "the Pods' nodes use $count subnet(s) in $(echo "$pod_zones" | wc -w) zone(s); none routes 0.0.0.0/0 to an internet gateway"
  else
    fail "$public of $count subnet(s) of the Pods' nodes route to an internet gateway"
  fi
fi

# 2. the ALB is internal
alb=$(awsr elbv2 describe-load-balancers --names "$WEB_ALB_NAME" --output json 2>/dev/null | jq -c '.LoadBalancers[0] // empty')
alb_arn=$(echo "$alb" | jq -r '.LoadBalancerArn // empty')
scheme=$(echo "$alb" | jq -r '.Scheme // empty')
state=$(echo "$alb" | jq -r '.State.Code // empty')
if [ "$scheme" = "internal" ] && [ "$state" = "active" ]; then
  pass "ALB $WEB_ALB_NAME is internal and active"
else
  fail "ALB $WEB_ALB_NAME: scheme '${scheme:-missing}', state '${state:-missing}' (want internal, active)"
fi

# every zone that has a Pod is a zone of the ALB: a Pod elsewhere gets no traffic
alb_zones=$(echo "$alb" | jq -r '[.AvailabilityZones[]?.ZoneName] | sort | join(" ")')
missing_zones=""
for zone in $pod_zones; do
  case " $alb_zones " in *" $zone "*) ;; *) missing_zones="$missing_zones $zone" ;; esac
done
if [ -n "$alb_zones" ] && [ -z "$missing_zones" ]; then
  pass "the ALB covers $(echo "$alb_zones" | wc -w) zones, every zone that has a Pod among them"
else
  fail "Pods run in zones the ALB does not cover:${missing_zones:- (ALB zones unknown)}"
fi

# 3. its security groups are the two the manifest names
want=$(printf '%s\n%s\n' "$(stack_output "$CORE_STACK" AlbSecurityGroupId)" "$ALB_BACKEND_SG_ID" | sort | tr '\n' ' ')
have=$(echo "$alb" | jq -r '.SecurityGroups[]?' | sort | tr '\n' ' ')
if [ -n "${have// /}" ] && [ "$want" = "$have" ]; then
  pass "ALB security groups are the two named: the CMA Desk group ($(tail4 "$(stack_output "$CORE_STACK" AlbSecurityGroupId)")) and the shared backend group ($(tail4 "$ALB_BACKEND_SG_ID"))"
else
  fail "ALB security groups differ from the two named ($(echo "$have" | wc -w) attached)"
fi

# 4. every target is healthy. After a rollout the Pods that left stay listed as draining
#    for the deregistration delay; they get no requests and are not counted.
groups=$(awsr elbv2 describe-target-groups --load-balancer-arn "$alb_arn" --query "TargetGroups[].TargetGroupArn" --output text 2>/dev/null)
healthy=0
total=0
draining=0
for group in $groups; do
  states=$(awsr elbv2 describe-target-health --target-group-arn "$group" --query "TargetHealthDescriptions[].TargetHealth.State" --output text 2>/dev/null)
  for state in $states; do
    if [ "$state" = "draining" ]; then draining=$((draining + 1)); continue; fi
    total=$((total + 1))
    [ "$state" = "healthy" ] && healthy=$((healthy + 1))
  done
done
note=""
[ "$draining" -gt 0 ] && note=" ($draining more draining after a rollout)"
if [ "$total" -ge 2 ] && [ "$healthy" = "$total" ]; then pass "$healthy of $total targets are healthy$note"; else fail "$healthy of $total targets are healthy (need 2 or more, all healthy)$note"; fi

# 5. the listener answers 403 by default, and only the origin-verify rule forwards.
#    The rule's header value is the secret: only the header name and the action are read.
listener=$(awsr elbv2 describe-listeners --load-balancer-arn "$alb_arn" --output json 2>/dev/null | jq -c '.Listeners[0] // empty')
default_action=$(echo "$listener" | jq -r '"\(.Port) \(.Protocol) \(.DefaultActions[0].Type) \(.DefaultActions[0].FixedResponseConfig.StatusCode // "")"')
if [ "$default_action" = "80 HTTP fixed-response 403" ]; then
  pass "listener HTTP:80 default action is a 403 fixed response"
else
  fail "listener default action is '${default_action:-missing}'"
fi
#    The values are counted, not read: two mean a replacement of the value was not finished.
rules=$(awsr elbv2 describe-rules --listener-arn "$(echo "$listener" | jq -r '.ListenerArn // empty')" --output json 2>/dev/null)
forwarding=$(echo "$rules" \
  | jq -r '[.Rules[] | select(.IsDefault | not) | select(any(.Actions[]; .Type == "forward"))
            | [.Conditions[] | select(.Field == "http-header") | .HttpHeaderConfig.HttpHeaderName] | join(",")] | join(" ")')
accepted=$(echo "$rules" \
  | jq -r '[.Rules[] | select(.IsDefault | not) | select(any(.Actions[]; .Type == "forward"))
            | .Conditions[] | select(.Field == "http-header") | .HttpHeaderConfig.Values[]] | length')
if [ "$forwarding" = "X-Origin-Verify" ] && [ "$accepted" = 1 ]; then
  pass "the only forwarding rule requires the header X-Origin-Verify and accepts one value"
elif [ "$forwarding" = "X-Origin-Verify" ]; then
  fail "the forwarding rule accepts ${accepted:-0} values for X-Origin-Verify: a replacement was not finished (run scripts/deploy.sh rotate-origin again)"
else
  fail "forwarding rules require: '${forwarding:-none}' (want exactly one rule on X-Origin-Verify)"
fi

# 6. a Pod cannot reach the ALB: the ALB's security group admits the CloudFront VPC origin only
address=$(echo "$alb" | jq -r '.DNSName // empty')
pod=$(echo "$pods" | jq -r '.items[0].metadata.name // empty')
if [ -z "$address" ] || [ -z "$pod" ]; then
  fail "no ALB address or no Pod for the request from inside the cluster"
else
  # The cluster may add instrumentation that prints its own lines first: only the line
  # this program prints is read.
  answer=$(kube -n "$WEB_NAMESPACE" exec "$pod" -c web -- node -e '
    fetch("http://" + process.argv[1] + "/healthz", { signal: AbortSignal.timeout(5000) })
      .then((r) => console.log("answered " + r.status), (e) => console.log("no answer: " + ((e.cause && e.cause.code) || e.name || "error")));
  ' "$address" 2>/dev/null | grep -E '^(answered|no answer)' | tail -1)
  # Only a timeout shows a security group dropping the packets. A name that does not
  # resolve (ENOTFOUND, a new ALB) or a refused connection proves nothing.
  case "$answer" in
    "no answer: TimeoutError") pass "a request from a Pod to the ALB gets no answer within 5 seconds" ;;
    *) fail "a request from a Pod to the ALB: ${answer:-could not run} (want a timeout)" ;;
  esac
fi

echo ""
if [ "$fails" = 0 ]; then echo "Result: all checks passed."; else echo "Result: $fails check(s) failed."; fi
[ "$fails" = 0 ]
