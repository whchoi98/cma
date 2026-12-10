#!/usr/bin/env bash
# Checks the deployed cma-desk-core stack. Read-only. IDs are masked.
set -u
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/deploy.sh"
load_env || exit 1

fails=0
pass() { echo "- [PASS] $*"; }
fail() { echo "- [FAIL] $*"; fails=$((fails + 1)); }
tail4() { printf '…%s' "${1: -4}"; }
awsr() { aws --region "$AWS_REGION" "$@"; }

echo "# cma-desk-core"
echo ""
echo "Run at $(date -u +%Y-%m-%dT%H:%M:%SZ). Stack status: $(stack_status "$CORE_STACK")."
echo ""

# outputs
keys="RunnerRepositoryUri WebRepositoryUri BucketName TableName SessionRoleArn SeoulGatewayArn UserPoolId UserPoolClientId CognitoDomain OriginVerifySecretArn CookieKeySecretArn AlbSecurityGroupId"
image=$(awsr cloudformation describe-stacks --stack-name "$CORE_STACK" --query "Stacks[0].Parameters[?ParameterKey=='RunnerImageUri'].ParameterValue | [0]" --output text 2>/dev/null)
if [ -n "$image" ] && [ "$image" != "None" ]; then keys="$keys RuntimeArn"; fi
missing=""
for key in $keys; do
  [ -n "$(stack_output "$CORE_STACK" "$key")" ] || missing="$missing $key"
done
if [ -z "$missing" ]; then pass "stack outputs present ($(echo "$keys" | wc -w) keys)"; else fail "missing stack outputs:$missing"; fi

# bucket: all four public access blocks
bucket=$(stack_output "$CORE_STACK" BucketName)
blocks=$(awsr s3api get-public-access-block --bucket "$bucket" --output json 2>/dev/null \
  | jq -r '.PublicAccessBlockConfiguration | [.BlockPublicAcls, .IgnorePublicAcls, .BlockPublicPolicy, .RestrictPublicBuckets] | map(select(. == true)) | length')
if [ "${blocks:-0}" = 4 ]; then pass "data bucket blocks public access (4 of 4 settings)"; else fail "data bucket public access block: ${blocks:-0} of 4 settings on"; fi

# table: TTL
table=$(stack_output "$CORE_STACK" TableName)
ttl=$(awsr dynamodb describe-time-to-live --table-name "$table" --query "TimeToLiveDescription.TimeToLiveStatus" --output text 2>/dev/null)
case "$ttl" in ENABLED|ENABLING) pass "session table TTL is $ttl" ;; *) fail "session table TTL is ${ttl:-unknown}" ;; esac

# gateway: IAM authorizer, target ready
gateway_arn=$(stack_output "$CORE_STACK" SeoulGatewayArn)
gateway_id=${gateway_arn##*/}
authorizer=$(awsr bedrock-agentcore-control get-gateway --gateway-identifier "$gateway_id" --query authorizerType --output text 2>/dev/null)
if [ "$authorizer" = "AWS_IAM" ]; then pass "gateway cma-desk-seoul ($(tail4 "$gateway_id")) authorizer is AWS_IAM"; else fail "gateway authorizer is ${authorizer:-unknown}"; fi
target=$(awsr bedrock-agentcore-control list-gateway-targets --gateway-identifier "$gateway_id" --output json 2>/dev/null \
  | jq -r '.items[] | select(.name == "seoul") | .status')
if [ "$target" = "READY" ]; then pass "gateway target 'seoul' is READY"; else fail "gateway target 'seoul' is ${target:-missing}"; fi

# session role: the tag the service requires
tag=$(awsr iam list-role-tags --role-name cma-desk-session-role --output json 2>/dev/null \
  | jq -r '.Tags[] | select(.Key == "ManagedAgentsExecutionRole") | .Value')
if [ "$tag" = "enabled" ]; then pass "session role carries ManagedAgentsExecutionRole=enabled"; else fail "session role tag ManagedAgentsExecutionRole is '${tag:-missing}'"; fi

# user pool: only an administrator creates users
admin_only=$(awsr cognito-idp describe-user-pool --user-pool-id "$(stack_output "$CORE_STACK" UserPoolId)" \
  --query "UserPool.AdminCreateUserConfig.AllowAdminCreateUserOnly" --output text 2>/dev/null)
if [ "$admin_only" = "True" ]; then pass "user pool: only an administrator creates users"; else fail "user pool self sign-up is not disabled"; fi

# Pod Identity association
association=$(awsr eks list-pod-identity-associations --cluster-name "$CLUSTER_NAME" --namespace cma-desk --service-account cma-desk-web --output json 2>/dev/null \
  | jq -r '.associations | length')
if [ "${association:-0}" = 1 ]; then pass "Pod Identity association cma-desk/cma-desk-web exists on $CLUSTER_NAME"; else fail "Pod Identity association cma-desk/cma-desk-web: ${association:-0} found"; fi

echo ""
if [ "$fails" = 0 ]; then echo "Result: all checks passed."; else echo "Result: $fails check(s) failed."; fi
[ "$fails" = 0 ]
