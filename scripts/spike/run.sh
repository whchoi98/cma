#!/usr/bin/env bash
# Runs one verification script with the stack outputs it needs in the environment.
#   scripts/spike/run.sh 02-models.mjs [args]
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck disable=SC1091
. "$here/../deploy.sh"
load_env

export AWS_REGION
CMA_RUNTIME_ARN=$(stack_output "$CORE_STACK" RuntimeArn)
CMA_SESSION_ROLE_ARN=$(stack_output "$CORE_STACK" SessionRoleArn)
CMA_SEOUL_GATEWAY_ARN=$(stack_output "$CORE_STACK" SeoulGatewayArn)
CMA_WEB_GATEWAY_ARN=$(stack_output "$WEB_SEARCH_STACK" GatewayArn "$WEB_SEARCH_REGION")
CMA_BUCKET=$(stack_output "$CORE_STACK" BucketName)
export CMA_RUNTIME_ARN CMA_SESSION_ROLE_ARN CMA_SEOUL_GATEWAY_ARN CMA_WEB_GATEWAY_ARN CMA_BUCKET
# The SDK prefers this token over SigV4; CMA needs the role session.
unset AWS_BEARER_TOKEN_BEDROCK

script=$1
shift
exec node "$here/$script" "$@"
