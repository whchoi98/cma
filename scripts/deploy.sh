#!/usr/bin/env bash
# Step-by-step deployment of CMA Desk.
#
#   scripts/deploy.sh <core|web-search|runner|skills|agent|web|edge|callback|status> [--dry-run]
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
    web|edge|callback)
      echo "'$command' is not implemented yet." >&2; exit 2 ;;
    *)
      echo "usage: $0 <core|web-search|runner|skills|agent|web|edge|callback|status> [--dry-run]" >&2; exit 2 ;;
  esac
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  main "$@"
fi
