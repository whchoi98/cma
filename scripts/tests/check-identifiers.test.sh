#!/usr/bin/env bash
# Tests for scripts/check-identifiers.sh.
# Fake identifiers are assembled at run time so this file never contains one.
set -u

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
script="$here/../check-identifiers.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

pass=0
fail=0

j() { printf '%s' "$@"; }

# case NAME EXPECTED_EXIT FILE_NAME CONTENT [MODE]
case_() {
  local name=$1 want=$2 file=$3 content=$4 mode=${5:---staged}
  local dir="$tmp/repo-$((pass + fail))"
  mkdir -p "$dir" && cd "$dir" || exit 2
  git init -q . && git config user.email t@example.com && git config user.name t
  mkdir -p "$(dirname "$file")"
  printf '%s\n' "$content" > "$file"
  git add -A
  if [ "$mode" = "--all" ]; then git commit -q -m init --no-verify; fi
  local out got
  out=$(bash "$script" "$mode" 2>&1)
  got=$?
  if [ "$got" = "$want" ]; then
    pass=$((pass + 1)); echo "PASS  $name"
  else
    fail=$((fail + 1)); echo "FAIL  $name (exit $got, want $want)"; echo "$out" | sed 's/^/      /'
  fi
  last_out=$out
}

acct=$(j 9876 5432 1098)
hex17=$(j 0a1b2c3d 4e5f6a7b 8)

case_ "account id"            1 a.txt "account $acct here"
case_ "arn with account"      1 a.txt "$(j 'arn:aws:iam:' ':' "$acct" ':role/x')"
case_ "cloudfront domain"     1 a.txt "$(j d1abcdefghijk2 . cloudfront . net)"
case_ "security group id"     1 a.txt "$(j sg - "$hex17")"
case_ "subnet id"             1 a.txt "$(j subnet - 0a1b2c3d)"
case_ "vpc id"                1 a.txt "$(j vpc - "$hex17")"
case_ "prefix list id"        1 a.txt "$(j pl - 0a1b2c3d)"
case_ "internal alb name"     1 a.txt "$(j internal - cma-desk-icn-private-1234567890 . ap-northeast-2 . elb . amazonaws . com)"
case_ "agent id"              1 a.txt "$(j agent _01 AbCdEfGhIjKlMnOpQrStUv)"
case_ "session id"            1 a.txt "$(j sesn _01 AbCdEfGhIjKlMnOpQrStUv)"
case_ "cognito pool id"       1 a.txt "$(j ap-northeast-2 _ AbCdEf123)"
case_ "cognito domain"        1 a.txt "$(j cma-desk-demo . auth . ap-northeast-2 . amazoncognito . com)"
case_ "runtime id"            1 a.txt "$(j cma_desk_runner - AbCdEf1234)"
case_ "gateway url"           1 a.txt "$(j cma-desk-seoul-abcdefghij . gateway . bedrock-agentcore . ap-northeast-2 . amazonaws . com)"
case_ "iam role unique id"   1 a.txt "$(j AROA ABCDEFGHIJKLMNOPQ)"
case_ "iam access key id"    1 a.txt "$(j AKIA ABCDEFGHIJKLMNOP)"
case_ "short AROA word"      0 a.txt "$(j AROA MA) and AKIAH"
case_ "example accounts"      0 a.txt "$(j 1111 2222 3333) and $(j 1234 5678 9012)"
case_ "no identifiers"        0 a.txt "plain text, region ap-northeast-2, sg-example, vpc-id"
case_ "lock file is skipped"  0 web/package-lock.json "account $acct here"
case_ "font dir is skipped"   0 web/ui/fonts/note.txt "account $acct here"
case_ "tracked file, --all"   1 a.txt "account $acct here" --all

# Output format: file:line: pattern name
case_ "output format"         1 dir/b.txt "$(printf 'ok\n%s' "$(j vpc - 0a1b2c3d)")"
if printf '%s\n' "$last_out" | grep -q '^dir/b.txt:2: vpc-id$'; then
  pass=$((pass + 1)); echo "PASS  output line is file:line: name"
else
  fail=$((fail + 1)); echo "FAIL  output line is file:line: name"; echo "$last_out" | sed 's/^/      /'
fi

# --staged looks at the staged content, not at the working tree.
dir="$tmp/staged"; mkdir -p "$dir" && cd "$dir" || exit 2
git init -q . && git config user.email t@example.com && git config user.name t
printf 'account %s\n' "$acct" > a.txt && git add a.txt && printf 'clean\n' > a.txt
bash "$script" --staged >/dev/null 2>&1
if [ $? = 1 ]; then pass=$((pass + 1)); echo "PASS  staged content is checked"
else fail=$((fail + 1)); echo "FAIL  staged content is checked"; fi

# A binary file (a font, an image) is skipped without a warning.
dir="$tmp/binary"; mkdir -p "$dir" && cd "$dir" || exit 2
git init -q . && git config user.email t@example.com && git config user.name t
printf 'OTTO\0\0\1 account %s\0\n' "$acct" > font.otf && git add font.otf
out=$(bash "$script" --staged 2>&1)
if [ $? = 0 ] && [ -z "$out" ]; then pass=$((pass + 1)); echo "PASS  binary file is skipped silently"
else fail=$((fail + 1)); echo "FAIL  binary file is skipped silently"; echo "$out" | sed 's/^/      /'; fi

echo "passed $pass, failed $fail"
[ "$fail" = 0 ]
