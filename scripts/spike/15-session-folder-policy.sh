#!/usr/bin/env bash
# 15: what the tool runner role allows a session to do in S3, by the IAM policy simulator.
# The role's policies name the folder with ${aws:AgentCoreRuntimeSourceSid}; the simulator is
# given that key with the ID of "session B" and asked about B's folder, A's folder and skills/.
# Read-only. Prints one line per case: the decision and whether it is the expected one.
#   scripts/spike/15-session-folder-policy.sh
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck disable=SC1091
. "$here/../deploy.sh"
load_env

bucket=$(stack_output "$CORE_STACK" BucketName)
role_name=$(aws cloudformation describe-stack-resource --region "$AWS_REGION" --stack-name "$CORE_STACK" \
  --logical-resource-id RunnerRole --query StackResourceDetail.PhysicalResourceId --output text)
account=$(aws sts get-caller-identity --query Account --output text)
role_arn="arn:aws:iam::${account}:role/${role_name}"
A=sesn_AAAAAAAAAAAAAAAAAAAAAAAA
B=sesn_BBBBBBBBBBBBBBBBBBBBBBBB
failed=0

# simulate <label> <expected> <action> <resource> [context entry ...]
simulate() {
  local label=$1 expected=$2 action=$3 resource=$4
  shift 4
  local decision
  decision=$(aws iam simulate-principal-policy --policy-source-arn "$role_arn" --action-names "$action" \
    --resource-arns "$resource" ${1:+--context-entries "$@"} \
    --query 'EvaluationResults[0].EvalDecision' --output text)
  local mark=ok
  [ "$decision" = "$expected" ] || { mark=UNEXPECTED; failed=1; }
  printf -- '- %-46s %-13s %s\n' "$label" "$decision" "$mark"
}

sid="ContextKeyName=aws:AgentCoreRuntimeSourceSid,ContextKeyValues=$B,ContextKeyType=string"
prefix() { printf 'ContextKeyName=s3:prefix,ContextKeyValues=%s,ContextKeyType=string' "$1"; }
object="arn:aws:s3:::${bucket}"

echo "Session B's tool runner (aws:AgentCoreRuntimeSourceSid = session B):"
simulate "GetObject    outputs/<B>/b.txt"        allowed      s3:GetObject    "$object/outputs/$B/b.txt" "$sid"
simulate "PutObject    outputs/<B>/new.txt"      allowed      s3:PutObject    "$object/outputs/$B/new.txt" "$sid"
simulate "ListBucket   prefix outputs/<B>/"      allowed      s3:ListBucket   "$object" "$sid" "$(prefix "outputs/$B/")"
simulate "GetObject    outputs/<A>/a.txt"        implicitDeny s3:GetObject    "$object/outputs/$A/a.txt" "$sid"
simulate "PutObject    outputs/<A>/from-b.txt"   implicitDeny s3:PutObject    "$object/outputs/$A/from-b.txt" "$sid"
simulate "DeleteObject outputs/<A>/a.txt"        implicitDeny s3:DeleteObject "$object/outputs/$A/a.txt" "$sid"
simulate "ListBucket   prefix outputs/<A>/"      implicitDeny s3:ListBucket   "$object" "$sid" "$(prefix "outputs/$A/")"
simulate "ListBucket   prefix outputs/"          implicitDeny s3:ListBucket   "$object" "$sid" "$(prefix "outputs/")"
simulate "GetObject    skills/seoul-chart/SKILL.md" allowed   s3:GetObject    "$object/skills/seoul-chart/SKILL.md" "$sid"
simulate "PutObject    skills/probe.txt"         implicitDeny s3:PutObject    "$object/skills/probe.txt" "$sid"
simulate "DeleteObject skills/seoul-chart/SKILL.md" implicitDeny s3:DeleteObject "$object/skills/seoul-chart/SKILL.md" "$sid"
echo "Without the session key (a call that AgentCore did not tag):"
simulate "GetObject    outputs/<B>/b.txt"        implicitDeny s3:GetObject    "$object/outputs/$B/b.txt"

[ "$failed" = 0 ] && echo "Result: every decision is the expected one." || { echo "Result: at least one decision is not the expected one."; exit 1; }
