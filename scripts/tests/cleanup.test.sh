#!/usr/bin/env bash
# Tests for scripts/cleanup.sh. Nothing real is touched: the script runs in a copy of the
# repository layout with fake `aws`, `kubectl` and `node` commands first in PATH. The fakes
# keep the "account" as files in a state folder and write every call to a log.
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
# state files: stack-<name> (holds its Project tag), alb, param, records and memrecords (a count
# or "error": the session records and the memory store records of the table), broken (a pattern: a call that matches it fails the way an unreachable service does)
all="$*"
echo "aws $all" >> "$CALLS"
if [ -f "$STATE/broken" ] && echo "$all" | grep -qE "$(cat "$STATE/broken")"; then
  echo "An error occurred (ServiceUnavailable) when calling the operation" >&2
  exit 255
fi
arg() { local want=$1; shift; while [ "$#" -gt 0 ]; do [ "$1" = "$want" ] && { echo "$2"; return; }; shift; done; }
stack=$(arg --stack-name "$@")
query=$(arg --query "$@")
case "$all" in
  *"cloudformation describe-stacks"*)
    [ -f "$STATE/stack-$stack" ] || { echo "An error occurred (ValidationError): Stack with id $stack does not exist" >&2; exit 254; }
    case "$query" in
      *StackStatus*) echo "CREATE_COMPLETE" ;;
      *Tags*) cat "$STATE/stack-$stack" ;;
      *TableName*) echo "cma-desk-sessions" ;;
      *BucketName*) echo "cma-desk-data-test" ;;
      *RunnerImageUri*) echo "registry.test/cma-desk-runner:keep" ;;
      *) echo "None" ;;
    esac ;;
  *"cloudformation list-stack-resources"*) echo 3 ;;
  *"cloudformation delete-stack"*) rm -f "$STATE/stack-$stack" ;;
  *"cloudformation wait"*) : ;;
  *"elbv2 describe-load-balancers"*)
    [ -f "$STATE/alb" ] || { echo "An error occurred (LoadBalancerNotFound)" >&2; exit 254; }
    echo "arn:test:alb" ;;
  *"elbv2 describe-tags"*) cat "$STATE/alb" ;;
  *"s3api list-objects-v2"*) echo 12 ;;
  *"s3 rm"*) : ;;
  *"ecr describe-repositories"*) : ;;
  *"ecr describe-images"*) echo '{"imageDetails":[{"imageDigest":"sha256:one","imageTags":["keep"]},{"imageDigest":"sha256:two","imageTags":["old"]}]}' ;;
  *"ecr batch-delete-image"*) : ;;
  *"ssm get-parameter"*) [ -f "$STATE/param" ] || { echo "An error occurred (ParameterNotFound)" >&2; exit 254; }; echo "/cma-desk/agent-id" ;;
  *"dynamodb scan"*memstore*) v=$(cat "$STATE/memrecords"); [ "$v" = "error" ] && exit 254; echo "$v" ;;
  *"dynamodb scan"*) v=$(cat "$STATE/records"); [ "$v" = "error" ] && exit 254; echo "$v" ;;
  *) echo "fake aws: unexpected call: $all" >&2; exit 99 ;;
esac
FAKE

cat > "$tmp/bin/kubectl" <<'FAKE'
#!/usr/bin/env bash
all="$*"
echo "kubectl $all" >> "$CALLS"
if [ -f "$STATE/broken" ] && echo "$all" | grep -qE "$(cat "$STATE/broken")"; then
  echo "Unable to connect to the server" >&2
  exit 1
fi
case "$all" in
  *"delete ingress"*) rm -f "$STATE/alb" ;;   # the controller removes the ALB with the Ingress
  *"delete namespace"*) rm -f "$STATE/namespace" ;;
  *"get namespace"*jsonpath*) [ -f "$STATE/namespace" ] && cat "$STATE/namespace" ;;
  *"get namespace"*) [ -f "$STATE/namespace" ] || { echo 'Error from server (NotFound): namespaces "cma-desk" not found' >&2; exit 1; } ;;
  *"get deployments"*) printf 'deployment/a\nservice/b\ningress/c\n' ;;
  *) echo "fake kubectl: unexpected call: $all" >&2; exit 99 ;;
esac
FAKE

cat > "$tmp/bin/node" <<'FAKE'
#!/usr/bin/env bash
# the three inline programs: memory (CMA_MEMORY_TABLE is set), sessions (CMA_TABLE is set)
# and agent (CMA_PARAMETER is set)
if [ -n "${CMA_MEMORY_TABLE:-}" ]; then
  echo "node memory yes=$CMA_YES table=$CMA_MEMORY_TABLE" >> "$CALLS"
  [ "$CMA_YES" = 1 ] && echo 0 > "$STATE/memrecords"
elif [ -n "${CMA_TABLE:-}" ]; then
  echo "node sessions yes=$CMA_YES table=$CMA_TABLE" >> "$CALLS"
  [ "$CMA_YES" = 1 ] && echo 0 > "$STATE/records"
else
  echo "node agent yes=$CMA_YES parameter=$CMA_PARAMETER" >> "$CALLS"
  [ "$CMA_YES" = 1 ] && rm -f "$STATE/param"
fi
exit 0
FAKE
chmod +x "$tmp/bin/aws" "$tmp/bin/kubectl" "$tmp/bin/node"

# ---------------------------------------------------------------- one run
# fresh: a deployed account. Later lines change it for a case.
fresh() {
  root="$tmp/root-$((pass + fail))"
  mkdir -p "$root/scripts" "$root/infra" "$root/state"
  cp "$here/../cleanup.sh" "$here/../deploy.sh" "$root/scripts/"
  cat > "$root/infra/env.local.sh" <<'ENV'
export AWS_REGION="ap-northeast-2"
export WEB_SEARCH_REGION="ap-northeast-1"
export KUBE_CONTEXT="test"
ENV
  for stack in cma-desk-core cma-desk-edge cma-desk-web-search; do echo "cma-desk" > "$root/state/stack-$stack"; done
  echo "cma-desk" > "$root/state/alb"
  echo "cma-desk" > "$root/state/namespace"
  echo "x" > "$root/state/param"
  echo 0 > "$root/state/records"
  echo 0 > "$root/state/memrecords"
  : > "$root/calls"
}
# run <args...>: sets out, code and calls
run() {
  out=$(PATH="$tmp/bin:$PATH" STATE="$root/state" CALLS="$root/calls" bash "$root/scripts/cleanup.sh" "$@" 2>&1)
  code=$?
  calls=$(cat "$root/calls")
}
# what counts as a call that deletes
DELETES='delete-stack|delete ingress|delete namespace|s3 rm|batch-delete-image|yes=1'
deleted() { echo "$calls" | grep -E "$DELETES"; }

# ---------------------------------------------------------------- cases
fresh; run all
if [ "$code" = 0 ] && [ -z "$(deleted)" ] && echo "$out" | tail -1 | grep -q "nothing was changed" \
    && [ "$(echo "$out" | grep -c '^would delete:')" -ge 6 ] && ls "$root/state" | grep -q stack-cma-desk-core; then
  ok "without --yes, all lists the targets and deletes nothing"
else no "without --yes, all lists the targets and deletes nothing" "$out"$'\n'"$(deleted)"; fi

fresh; run all --yse
if [ "$code" = 2 ] && [ -z "$calls" ]; then ok "an unknown option stops before any call"; else no "an unknown option stops before any call" "$out"; fi

fresh; run everything --yes
if [ "$code" = 2 ] && [ -z "$calls" ]; then ok "an unknown target stops before any call"; else no "an unknown target stops before any call" "$out"; fi

fresh; echo "other-project" > "$root/state/stack-cma-desk-edge"; run edge --yes
if [ "$code" = 1 ] && [ -z "$(deleted)" ] && echo "$out" | grep -q "refused"; then ok "a stack without the tag Project=cma-desk is refused"; else no "a stack without the tag Project=cma-desk is refused" "$out"; fi

fresh; echo "other-project" > "$root/state/namespace"; run web --yes
if [ "$code" = 1 ] && [ -z "$(deleted)" ] && echo "$out" | grep -q "refused"; then ok "a namespace without the label is refused"; else no "a namespace without the label is refused" "$out"; fi

fresh; echo "other-project" > "$root/state/alb"; run web --yes
if [ "$code" = 1 ] && [ -z "$(deleted)" ] && echo "$out" | grep -q "refused"; then ok "an ALB without the tag is refused"; else no "an ALB without the tag is refused" "$out"; fi

fresh; run web --yes
if [ "$code" = 1 ] && [ -z "$(deleted)" ] && echo "$out" | grep -q "cleanup.sh edge --yes"; then ok "web is refused while the edge stack exists"; else no "web is refused while the edge stack exists" "$out"; fi

fresh; rm "$root/state/stack-cma-desk-edge"; run core --yes
if [ "$code" = 1 ] && [ -z "$(deleted)" ] && echo "$out" | grep -q "cleanup.sh web --yes"; then ok "core is refused while the namespace or the ALB exists"; else no "core is refused while the namespace or the ALB exists" "$out"; fi

fresh; rm "$root/state/stack-cma-desk-edge" "$root/state/namespace" "$root/state/alb"; run core --yes
if [ "$code" = 1 ] && [ -z "$(deleted)" ] && echo "$out" | grep -q "cleanup.sh agent --yes"; then ok "core is refused while the agent parameter exists"; else no "core is refused while the agent parameter exists" "$out"; fi

fresh; rm "$root/state/stack-cma-desk-edge" "$root/state/namespace" "$root/state/alb" "$root/state/param"; echo 3 > "$root/state/records"; run core --yes
if [ "$code" = 1 ] && [ -z "$(deleted)" ] && echo "$out" | grep -q "cleanup.sh sessions --yes"; then ok "core is refused while sessions are recorded"; else no "core is refused while sessions are recorded" "$out"; fi

fresh; rm "$root/state/stack-cma-desk-edge" "$root/state/namespace" "$root/state/alb" "$root/state/param"; echo error > "$root/state/records"; run core --yes
if [ "$code" = 1 ] && [ -z "$(deleted)" ] && echo "$out" | grep -q "could not be counted"; then ok "core is refused when the session records cannot be counted"; else no "core is refused when the session records cannot be counted" "$out"$'\n'"$(deleted)"; fi

# memory stores live in CMA, outside the stacks: without their records nobody finds them again
fresh; run memory
if [ "$code" = 0 ] && [ -z "$(deleted)" ] && echo "$calls" | grep -q "^node memory yes=0 table=cma-desk-sessions$" && echo "$out" | tail -1 | grep -q "nothing was changed"; then
  ok "without --yes, memory only counts the stores"
else no "without --yes, memory only counts the stores" "$out"$'\n'"$calls"; fi

fresh; echo 2 > "$root/state/memrecords"; run memory --yes
if [ "$code" = 0 ] && echo "$calls" | grep -q "^node memory yes=1 table=cma-desk-sessions$" && [ "$(cat "$root/state/memrecords")" = 0 ]; then
  ok "memory --yes deletes the stores and their records"
else no "memory --yes deletes the stores and their records" "$out"$'\n'"$calls"; fi

fresh; rm "$root/state/stack-cma-desk-core"; run memory --yes
if [ "$code" = 0 ] && ! echo "$calls" | grep -q "^node" && echo "$out" | grep -q "no session table"; then
  ok "memory has nothing to do without the session table"
else no "memory has nothing to do without the session table" "$out"$'\n'"$calls"; fi

fresh; rm "$root/state/stack-cma-desk-edge" "$root/state/namespace" "$root/state/alb" "$root/state/param"; echo 2 > "$root/state/memrecords"; run core --yes
if [ "$code" = 1 ] && [ -z "$(deleted)" ] && echo "$out" | grep -q "cleanup.sh memory --yes"; then ok "core is refused while memory stores are recorded"; else no "core is refused while memory stores are recorded" "$out"$'\n'"$(deleted)"; fi

fresh; rm "$root/state/stack-cma-desk-edge" "$root/state/namespace" "$root/state/alb" "$root/state/param"; echo error > "$root/state/memrecords"; run core --yes
if [ "$code" = 1 ] && [ -z "$(deleted)" ] && echo "$out" | grep -q "memory store records could not be counted"; then ok "core is refused when the memory store records cannot be counted"; else no "core is refused when the memory store records cannot be counted" "$out"$'\n'"$(deleted)"; fi

# a check that cannot be made is a failed check
gone() { rm -f "$root/state/stack-cma-desk-edge" "$root/state/namespace" "$root/state/alb" "$root/state/param"; }
for broken in "ssm get-parameter" "get namespace" "describe-load-balancers" "describe-stacks.*cma-desk-edge"; do
  fresh; gone; echo "$broken" > "$root/state/broken"; run core --yes
  if [ "$code" = 1 ] && [ -z "$(deleted)" ] && echo "$out" | grep -q "refused"; then ok "core is refused when '$broken' does not answer"; else no "core is refused when '$broken' does not answer" "$out"$'\n'"$(deleted)"; fi
done

fresh; rm "$root/state/stack-cma-desk-edge"; echo "describe-stacks.*cma-desk-edge" > "$root/state/broken"; run web --yes
if [ "$code" = 1 ] && [ -z "$(deleted)" ] && echo "$out" | grep -q "refused"; then ok "web is refused when CloudFormation does not answer about the edge stack"; else no "web is refused when CloudFormation does not answer about the edge stack" "$out"$'\n'"$(deleted)"; fi

fresh; echo "describe-stacks" > "$root/state/broken"; run edge --yes
if [ "$code" = 1 ] && [ -z "$(deleted)" ] && echo "$out" | grep -q "refused"; then ok "a stack CloudFormation does not answer about is not deleted"; else no "a stack CloudFormation does not answer about is not deleted" "$out"$'\n'"$(deleted)"; fi

fresh; sed -i 's/^export KUBE_CONTEXT=.*/export KUBE_CONTEXT=""/' "$root/infra/env.local.sh"; rm "$root/state/stack-cma-desk-edge"; run web --yes
if [ "$code" = 1 ] && [ -z "$(deleted)" ] && ! echo "$calls" | grep -q '^kubectl'; then ok "an empty KUBE_CONTEXT is refused before kubectl runs"; else no "an empty KUBE_CONTEXT is refused before kubectl runs" "$out"$'\n'"$(echo "$calls" | grep '^kubectl')"; fi

fresh; run runner-images --yes
if [ "$code" = 0 ] && echo "$calls" | grep -q "batch-delete-image.*sha256:two" && ! echo "$calls" | grep -q "batch-delete-image.*sha256:one"; then
  ok "runner-images keeps the image the runtime uses"
else no "runner-images keeps the image the runtime uses" "$out"$'\n'"$calls"; fi

fresh; run all --yes
order=$(deleted | sed -E 's/^(aws|kubectl|node) //' | awk '
  /^sessions/ {print "sessions"} /^memory/ {print "memory"} /^agent/ {print "agent"}
  /delete-stack/ {for (i = 1; i <= NF; i++) if ($i == "--stack-name") print "stack:" $(i + 1)}
  /delete ingress/ {print "ingress"} /delete namespace/ {print "namespace"}
  /s3 rm/ {print "bucket"} /batch-delete-image/ {print "images"}' | tr '\n' ' ')
want="sessions memory agent stack:cma-desk-edge ingress namespace bucket images images stack:cma-desk-core stack:cma-desk-web-search "
if [ "$code" = 0 ] && [ "$order" = "$want" ] && [ "$(ls "$root/state" | tr '\n' ' ')" = "memrecords records " ]; then
  ok "all --yes deletes in the reverse order of the deployment and leaves nothing"
else no "all --yes deletes in the reverse order of the deployment and leaves nothing" "order: $order"$'\n'"left: $(ls "$root/state" | tr '\n' ' ')"$'\n'"$out"; fi

echo ""
echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
