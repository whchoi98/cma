#!/usr/bin/env bash
# Tests for the web and rotate-origin stages of scripts/deploy.sh. Nothing real is touched:
# the script runs in a copy of the repository layout with fake `aws`, `kubectl`, `git`,
# `docker` and `sleep` commands first in PATH. The fakes keep the "account" as files in a
# state folder and write every call to a log.
#
# The fakes also watch the one thing a replacement of the origin-verify value must never
# do: leave the ALB without the value CloudFront sends at that moment. When that happens
# they write the file `outage`.
set -u

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

pass=0
fail=0
ok() { pass=$((pass + 1)); echo "PASS  $1"; }
no() { fail=$((fail + 1)); echo "FAIL  $1"; [ -n "${2:-}" ] && echo "$2" | sed 's/^/      /'; }

# ---------------------------------------------------------------- the fakes
mkdir -p "$tmp/bin"

cat > "$tmp/bin/aws" <<'FAKE'
#!/usr/bin/env bash
# state files: stack-<name>.json (StackStatus, Outputs, Parameters), secret-versions (version
# -> stages), secret-value-<version>, alb-accepts (one value a line), cloudfront-sends (a
# version), broken (a pattern: a matching call fails the way an unreachable service does,
# after `broken-skip` matching calls were let through), edge-fails (how a failed edge update
# leaves the stack: new-parameter or old-parameter)
all="$*"
echo "aws $all" >> "$CALLS"
if [ -f "$STATE/broken" ] && echo "$all" | grep -qE "$(cat "$STATE/broken")"; then
  skip=$(cat "$STATE/broken-skip" 2>/dev/null || echo 0)
  if [ "$skip" -gt 0 ]; then
    echo $((skip - 1)) > "$STATE/broken-skip"
  else
    echo "An error occurred (ServiceUnavailable) when calling the operation" >&2
    exit 255
  fi
fi
arg() { local want=$1; shift; while [ "$#" -gt 0 ]; do [ "$1" = "$want" ] && { echo "$2"; return; }; shift; done; }
stack=$(arg --stack-name "$@")
query=$(arg --query "$@")
output=$(arg --output "$@")
file="$STATE/stack-$stack.json"
current() { jq -r 'to_entries[] | select(.value | index("AWSCURRENT")) | .key' "$STATE/secret-versions"; }
set_stack() { local t; t=$(mktemp); jq "$@" "$file" > "$t" && mv "$t" "$file"; }
case "$all" in
  *"cloudformation describe-stacks"*)
    [ -f "$file" ] || { echo "An error occurred (ValidationError) when calling the DescribeStacks operation: Stack with id $stack does not exist" >&2; exit 254; }
    case "$query" in
      "") jq '{Stacks: [.]}' "$file" ;;
      *StackStatus*) jq -r '.StackStatus' "$file" ;;
      *"OutputKey=="*)
        key=${query#*OutputKey==\'}; key=${key%%\'*}
        jq -r --arg k "$key" '[.Outputs[] | select(.OutputKey == $k) | .OutputValue][0] // "None"' "$file" ;;
      *"ParameterKey=="*)
        key=${query#*ParameterKey==\'}; key=${key%%\'*}
        jq -r --arg k "$key" '[.Parameters[] | select(.ParameterKey == $k) | .ParameterValue][0] // "None"' "$file" ;;
      *) echo "fake aws: unexpected query: $query" >&2; exit 99 ;;
    esac ;;
  *"cloudformation deploy"*)
    version=$(echo "$all" | grep -oE 'OriginVerifyVersion=[^ ]+' | cut -d= -f2)
    echo "edge-deploy accepted=$(grep -c . "$STATE/alb-accepts")" >> "$CALLS"
    if [ -f "$STATE/edge-fails" ]; then
      # CloudFront keeps sending what it sent; the stack is left UPDATE_FAILED
      if [ "$(cat "$STATE/edge-fails")" = "new-parameter" ]; then
        set_stack --arg v "$version" '.StackStatus = "UPDATE_FAILED" | (.Parameters[] | select(.ParameterKey == "OriginVerifyVersion") | .ParameterValue) = $v'
      else
        set_stack '.StackStatus = "UPDATE_FAILED"'
      fi
      exit 255
    fi
    # from here CloudFront sends the value of this version: the ALB must accept it already
    grep -qx "$(cat "$STATE/secret-value-$version")" "$STATE/alb-accepts" \
      || echo "edge deploy: the ALB does not accept the value CloudFront sends from now" >> "$STATE/outage"
    echo "$version" > "$STATE/cloudfront-sends"
    set_stack --arg v "$version" '.StackStatus = "UPDATE_COMPLETE" | (.Parameters[] | select(.ParameterKey == "OriginVerifyVersion") | .ParameterValue) = $v' ;;
  *"cloudformation describe-stack-events"*) echo '{"StackEvents":[]}' ;;
  *"secretsmanager describe-secret"*) jq '{VersionIdsToStages: .}' "$STATE/secret-versions" ;;
  *"secretsmanager get-secret-value"*)
    version=$(arg --version-id "$@"); [ -n "$version" ] || version=$(current)
    cat "$STATE/secret-value-$version" ;;
  *"secretsmanager get-random-password"*) printf 'New%045d\n' "$(ls "$STATE" | grep -c '^secret-value-')" ;;
  *"secretsmanager put-secret-value"*)
    value=$(cat); old=$(current); new="v$(( $(ls "$STATE" | grep -c '^secret-value-') + 1 ))"
    printf '%s' "$value" > "$STATE/secret-value-$new"
    jq -n --arg new "$new" --arg old "$old" '{($new): ["AWSCURRENT"], ($old): ["AWSPREVIOUS"]}' > "$STATE/secret-versions" ;;
  *"ecr describe-images"*) : ;;
  *"elbv2 describe-load-balancers"*)
    if [ "$output" = json ]; then echo '{"LoadBalancers":[{"LoadBalancerArn":"arn:test:alb","DNSName":"internal-test.elb.test"}]}'; else echo "arn:test:alb"; fi ;;
  *"elbv2 describe-listeners"*) echo "arn:test:listener" ;;
  *"elbv2 describe-rules"*)
    jq -R -s '{Rules: [
      {IsDefault: false, Actions: [{Type: "forward"}], Conditions: [{Field: "http-header",
        HttpHeaderConfig: {HttpHeaderName: "X-Origin-Verify", Values: (split("\n") | map(select(length > 0)))}}]},
      {IsDefault: true, Actions: [{Type: "fixed-response"}], Conditions: []}]}' "$STATE/alb-accepts" ;;
  *) echo "fake aws: unexpected call: $all" >&2; exit 99 ;;
esac
FAKE

cat > "$tmp/bin/kubectl" <<'FAKE'
#!/usr/bin/env bash
# state files: apply-fails (the server refuses the manifest), lbc-stuck (the load balancer
# controller does not write the rule), applied.yaml (the last manifest the server took)
all="$*"
echo "kubectl $all" >> "$CALLS"
case "$all" in
  "--context test "*) ;;
  *) echo "fake kubectl: called without the context of the environment file" >&2; exit 1 ;;
esac
case "$all" in
  *"apply -f -"*)
    manifest=$(cat)
    if [ -f "$STATE/apply-fails" ]; then
      echo 'Error from server (InternalError): admission webhook "vingress.elbv2.k8s.aws" denied the request' >&2
      exit 1
    fi
    [ -n "$manifest" ] || { echo "error: no objects passed to apply" >&2; exit 1; }
    echo "$manifest" > "$STATE/applied.yaml"
    if [ ! -f "$STATE/lbc-stuck" ]; then
      echo "$manifest" | grep 'conditions.cma-desk-web' | grep -oE '"values":\[[^]]*\]' \
        | grep -oE '"[A-Za-z0-9]{32,}"' | tr -d '"' > "$STATE/alb-accepts"
    fi
    grep -qx "$(cat "$STATE/secret-value-$(cat "$STATE/cloudfront-sends")")" "$STATE/alb-accepts" \
      || echo "apply: the ALB stopped accepting the value CloudFront sends" >> "$STATE/outage" ;;
  *"rollout status"*) echo "deployment \"cma-desk-web\" successfully rolled out" ;;
  *"get ingress"*) echo "internal-test-1234.region.elb.test" ;;
  *"get pods"*) printf 'pod/a\npod/b\n' ;;
  *"get namespace"*) echo "namespace/cma-desk" ;;
  *) echo "fake kubectl: unexpected call: $all" >&2; exit 99 ;;
esac
FAKE

cat > "$tmp/bin/git" <<'FAKE'
#!/usr/bin/env bash
case "$*" in
  *"log -1 --format=%h -- web"*) echo "abc1234" ;;
  *"status --porcelain -- web"*) : ;;
  *) echo "fake git: unexpected call: $*" >&2; exit 99 ;;
esac
FAKE

printf '#!/usr/bin/env bash\nexit 0\n' > "$tmp/bin/sleep"
printf '#!/usr/bin/env bash\necho "docker $*" >> "$CALLS"\nexit 99\n' > "$tmp/bin/docker"
chmod +x "$tmp/bin/"*

# ---------------------------------------------------------------- one run
# fresh: a deployed app. CloudFront sends version v1 and the ALB accepts its value.
fresh() {
  root="$tmp/root-$((pass + fail))"
  mkdir -p "$root/scripts" "$root/infra/k8s" "$root/state"
  cp "$here/../deploy.sh" "$root/scripts/"
  cp "$here/../../infra/k8s/web.yaml" "$root/infra/k8s/"
  : > "$root/infra/edge.yaml"
  cat > "$root/infra/env.local.sh" <<'ENV'
export AWS_REGION="ap-northeast-2"
export WEB_SEARCH_REGION="ap-northeast-1"
export CLUSTER_NAME="test-cluster"
export KUBE_CONTEXT="test"
export VPC_ID="vpc-test"
export ALB_SUBNET_IDS="subnet-a,subnet-b"
export VPC_ORIGIN_SG_ID="sg-origin"
export CLUSTER_SG_ID="sg-cluster"
export ALB_BACKEND_SG_ID="sg-backend"
export SEOUL_MCP_RUNTIME_ID="runtime-test"
ENV
  jq -n '{StackStatus: "UPDATE_COMPLETE",
    Parameters: [{ParameterKey: "PublicBaseUrl", ParameterValue: "https://desk.test"}],
    Outputs: ([["WebRepositoryUri", "registry.test/cma-desk-web"], ["TableName", "cma-desk-sessions"],
      ["BucketName", "cma-desk-data-test"], ["RuntimeArn", "arn:test:runtime"], ["CognitoDomain", "desk.auth.test"],
      ["UserPoolClientId", "client-test"], ["UserPoolId", "pool-test"], ["CookieKeySecretArn", "arn:test:cookie"],
      ["AlbSecurityGroupId", "sg-alb"], ["OriginVerifySecretArn", "arn:test:origin"]]
      | map({OutputKey: .[0], OutputValue: .[1]}))}' > "$root/state/stack-cma-desk-core.json"
  jq -n '{StackStatus: "UPDATE_COMPLETE", Outputs: [],
    Parameters: [{ParameterKey: "OriginVerifyVersion", ParameterValue: "v1"}]}' > "$root/state/stack-cma-desk-edge.json"
  echo '{"v1":["AWSCURRENT"]}' > "$root/state/secret-versions"
  printf 'Old%045d' 1 > "$root/state/secret-value-v1"
  echo v1 > "$root/state/cloudfront-sends"
  printf 'Old%045d\n' 1 > "$root/state/alb-accepts"
  : > "$root/calls"
}
# run <args...>: sets out, code and calls
run() {
  out=$(PATH="$tmp/bin:$PATH" STATE="$root/state" CALLS="$root/calls" bash "$root/scripts/deploy.sh" "$@" 2>&1)
  code=$?
  calls=$(cat "$root/calls")
}
outage() { cat "$root/state/outage" 2>/dev/null; }
edge_deployed() { echo "$calls" | grep -c "cloudformation deploy"; }
current_version() { jq -r 'to_entries[] | select(.value | index("AWSCURRENT")) | .key' "$root/state/secret-versions"; }
# the ALB accepts exactly the current value, and CloudFront sends it
settled() {
  [ "$(cat "$root/state/alb-accepts")" = "$(cat "$root/state/secret-value-$(current_version)")" ] \
    && [ "$(cat "$root/state/cloudfront-sends")" = "$(current_version)" ]
}
report() { printf 'exit %s\noutage: %s\n%s\n%s' "$code" "$(outage)" "$out" "$(echo "$calls" | grep -E 'deploy|apply|put-secret|edge-deploy')"; }

# ---------------------------------------------------------------- cases
name="rotate-origin replaces the value: CloudFront and the ALB end on the new one"
fresh; run rotate-origin
if [ "$code" = 0 ] && [ -z "$(outage)" ] && settled && [ "$(current_version)" = v2 ] \
    && echo "$calls" | grep -q "edge-deploy accepted=2"; then ok "$name"; else no "$name" "$(report)"; fi

name="a manifest the cluster refuses stops the replacement before CloudFront changes"
fresh; touch "$root/state/apply-fails"; run rotate-origin
if [ "$code" != 0 ] && [ -z "$(outage)" ] && [ "$(edge_deployed)" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="a rule the controller did not write stops the replacement before CloudFront changes"
fresh; touch "$root/state/lbc-stuck"; run rotate-origin
if [ "$code" != 0 ] && [ -z "$(outage)" ] && [ "$(edge_deployed)" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="an edge stack CloudFormation does not answer about never narrows the ALB rule"
fresh; echo "describe-stacks.*cma-desk-edge" > "$root/state/broken"; echo 1 > "$root/state/broken-skip"; run rotate-origin
if [ "$code" != 0 ] && [ -z "$(outage)" ] && [ "$(edge_deployed)" = 0 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="a core stack CloudFormation does not answer about never sets a placeholder address"
fresh; echo "describe-stacks.*cma-desk-core.*(Parameters|--output json)" > "$root/state/broken"; run web
if [ "$code" != 0 ] && ! grep -q "pending.invalid" "$root/state/applied.yaml" 2>/dev/null; then ok "$name"; else no "$name" "$(report)"; fi

for model in new-parameter old-parameter; do
  name="after a failed edge update ($model) the next run finishes without a second new value"
  fresh; echo "$model" > "$root/state/edge-fails"; run rotate-origin
  first=$code
  rm "$root/state/edge-fails"; run rotate-origin
  if [ "$first" != 0 ] && [ "$code" = 0 ] && [ -z "$(outage)" ] && settled && [ "$(current_version)" = v2 ] \
      && [ "$(ls "$root/state" | grep -c '^secret-value-')" = 2 ]; then ok "$name"; else no "$name" "first exit $first"$'\n'"$(report)"; fi
done

name="web keeps both values while the edge stack is in a failed state"
fresh; echo new-parameter > "$root/state/edge-fails"; run rotate-origin; run web
if [ "$code" = 0 ] && [ -z "$(outage)" ] && [ "$(grep -c . "$root/state/alb-accepts")" = 2 ]; then ok "$name"; else no "$name" "$(report)"; fi

name="an empty KUBE_CONTEXT is refused before kubectl runs"
fresh; sed -i 's/^export KUBE_CONTEXT=.*/export KUBE_CONTEXT=""/' "$root/infra/env.local.sh"; run web
if [ "$code" != 0 ] && ! echo "$calls" | grep -q '^kubectl'; then ok "$name"; else no "$name" "$(report)"$'\n'"$(echo "$calls" | grep '^kubectl')"; fi

name="rotate-origin --dry-run writes nothing"
fresh; run rotate-origin --dry-run
if [ "$code" = 0 ] && ! echo "$calls" | grep -qE 'put-secret-value|apply|cloudformation deploy'; then ok "$name"; else no "$name" "$(report)"; fi

echo ""
echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
