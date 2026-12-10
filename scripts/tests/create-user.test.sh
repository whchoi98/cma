#!/usr/bin/env bash
# Tests for scripts/create-user.sh. Nothing real is touched: the script runs in a copy of the
# repository layout with a fake `aws` first in PATH. The terminal the script asks for is a
# pseudo-terminal made by script(1), and the password typed there is a made-up test value.
set -u

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

pass=0
fail=0
ok() { pass=$((pass + 1)); echo "PASS  $1"; }
no() { fail=$((fail + 1)); echo "FAIL  $1"; [ -n "${2:-}" ] && echo "$2" | sed 's/^/      /'; }

if ! command -v script >/dev/null 2>&1; then
  echo "script(1) is missing: these tests need it for a pseudo-terminal" >&2
  exit 2
fi

# ---------------------------------------------------------------- the fake
mkdir -p "$tmp/bin"
cat > "$tmp/bin/aws" <<'FAKE'
#!/usr/bin/env bash
# state files: user-<name> (the user exists), password-<name> (what arrived on standard input),
# refuse-password (the pool refuses the password the way a too-short one is refused)
all="$*"
echo "aws $all" >> "$CALLS"
arg() { local want=$1; shift; while [ "$#" -gt 0 ]; do [ "$1" = "$want" ] && { echo "$2"; return; }; shift; done; }
name=$(arg --username "$@")
case "$all" in
  *"cloudformation describe-stacks"*) echo "pool-test" ;;
  *"cognito-idp admin-get-user"*)
    [ -f "$STATE/user-$name" ] || { echo "An error occurred (UserNotFoundException)" >&2; exit 254; } ;;
  *"cognito-idp admin-create-user"*) : > "$STATE/user-$name" ;;
  *"cognito-idp admin-set-user-password"*)
    [ "$(arg --password "$@")" = "file:///dev/stdin" ] || { echo "fake aws: the password was an argument" >&2; exit 99; }
    if [ -f "$STATE/refuse-password" ]; then
      cat > /dev/null
      echo "An error occurred (InvalidPasswordException): Password did not conform with policy: Password not long enough" >&2
      exit 254
    fi
    cat > "$STATE/password-$name" ;;
  *) echo "fake aws: unexpected call: $all" >&2; exit 99 ;;
esac
FAKE
chmod +x "$tmp/bin/aws"

# ---------------------------------------------------------------- one run
fresh() {
  root="$tmp/root-$((pass + fail))"
  mkdir -p "$root/scripts" "$root/infra" "$root/state"
  cp "$here/../create-user.sh" "$here/../deploy.sh" "$root/scripts/"
  echo 'export AWS_REGION="ap-northeast-2"' > "$root/infra/env.local.sh"
  : > "$root/calls"
}
# run_plain <name>: no terminal. Sets out, code and calls
run_plain() {
  out=$(PATH="$tmp/bin:$PATH" STATE="$root/state" CALLS="$root/calls" bash "$root/scripts/create-user.sh" "$1" 2>&1 < /dev/null)
  code=$?
  calls=$(cat "$root/calls")
}
# run_tty <name> <first entry> <second entry>: in a pseudo-terminal. Sets out, code and calls
run_tty() {
  out=$(printf '%s\n%s\n' "$2" "$3" \
    | PATH="$tmp/bin:$PATH" STATE="$root/state" CALLS="$root/calls" \
      script -qec "bash '$root/scripts/create-user.sh' '$1'" /dev/null 2>&1)
  code=$?
  calls=$(cat "$root/calls")
}
typed="Made-Up-Test-Value-1"

# ---------------------------------------------------------------- cases
fresh; run_plain "demo@example.com"
if [ "$code" = 2 ] && echo "$out" | grep -q "run this in a terminal" && [ -z "$calls" ]; then
  ok "a name in the form of an email address passes the name check"
else no "a name in the form of an email address passes the name check" "$out"; fi

refused=""
for name in "a b" "a;b" "a/b" 'a$b' "" "$(printf 'x%.0s' $(seq 1 65))"; do
  fresh; run_plain "$name"
  if [ "$code" != 2 ] || ! echo "$out" | grep -q "^usage:" || [ -n "$calls" ]; then refused="$refused [$name]"; fi
done
if [ -z "$refused" ]; then ok "names with other characters, empty names and names over 64 characters are refused before any call"
else no "names with other characters, empty names and names over 64 characters are refused before any call" "accepted:$refused"; fi

fresh; run_tty "demo@example.com" "$typed" "$typed"
if [ "$code" = 0 ] \
    && echo "$calls" | grep -q "admin-create-user .*--username demo@example.com --message-action SUPPRESS" \
    && [ "$(cat "$root/state/password-demo@example.com" 2>/dev/null)" = "$typed" ] \
    && ! echo "$calls" | grep -q "$typed"; then
  ok "a new user with an email-form name is created and the password goes on standard input only"
else no "a new user with an email-form name is created and the password goes on standard input only" "$out"$'\n'"$calls"; fi

fresh; : > "$root/state/user-demo@example.com"; run_tty "demo@example.com" "$typed" "$typed"
if [ "$code" = 0 ] && ! echo "$calls" | grep -q "admin-create-user" \
    && [ "$(cat "$root/state/password-demo@example.com" 2>/dev/null)" = "$typed" ]; then
  ok "an existing user only gets a new password"
else no "an existing user only gets a new password" "$out"$'\n'"$calls"; fi

fresh; run_tty "demo@example.com" "$typed" "another-value"
if [ "$code" = 1 ] && echo "$out" | grep -q "nothing was changed" && ! echo "$calls" | grep -q "cognito-idp"; then
  ok "two entries that differ change nothing"
else no "two entries that differ change nothing" "$out"$'\n'"$calls"; fi

fresh; : > "$root/state/refuse-password"; run_tty "demo@example.com" "$typed" "$typed"
if [ "$code" = 1 ] && echo "$out" | grep -q "the password was not set" && echo "$out" | grep -q "InvalidPasswordException"; then
  ok "a password the pool refuses is reported and the run fails"
else no "a password the pool refuses is reported and the run fails" "$out"$'\n'"$calls"; fi

echo
echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
