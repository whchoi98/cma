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
case_ "memory store id"       1 a.txt "$(j memstore _01 AbCdEfGhIjKlMnOpQrStUv)"
case_ "memory id"             1 a.txt "$(j mem _01 AbCdEfGhIjKlMnOpQrStUv)"
case_ "memory version id"     1 a.txt "$(j memver _01 AbCdEfGhIjKlMnOpQrStUv)"
case_ "masked memory ids"     0 a.txt "memstore_001 holds mem_001, and the tools are memory_read and memory_write"
case_ "cognito pool id"       1 a.txt "$(j ap-northeast-2 _ AbCdEf123)"
case_ "cognito domain"        1 a.txt "$(j cma-desk-demo . auth . ap-northeast-2 . amazoncognito . com)"
case_ "runtime id"            1 a.txt "$(j cma_desk_runner - AbCdEf1234)"
case_ "gateway url"           1 a.txt "$(j cma-desk-seoul-abcdefghij . gateway . bedrock-agentcore . ap-northeast-2 . amazonaws . com)"
case_ "iam role unique id"   1 a.txt "$(j AROA ABCDEFGHIJKLMNOPQ)"
case_ "iam access key id"    1 a.txt "$(j AKIA ABCDEFGHIJKLMNOP)"
case_ "short AROA word"      0 a.txt "$(j AROA MA) and AKIAH"
case_ "example accounts"      0 a.txt "$(j 1111 2222 3333) and $(j 1234 5678 9012)"
case_ "example access key"   0 a.txt "key $(j AKIA IOSFODNN7 EXAMPLE) from the AWS documentation"
case_ "no identifiers"        0 a.txt "plain text, region ap-northeast-2, sg-example, vpc-id"
case_ "lock file is skipped"  0 web/package-lock.json "account $acct here"
case_ "font file is skipped"  0 web/ui/fonts/a.woff2 "account $acct here"
case_ "runner font is skipped" 0 runner/fonts/a.otf "account $acct here"
case_ "text beside fonts is read" 1 web/ui/fonts/note.txt "account $acct here"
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

# repo NAME: a new empty repository to stage files in
repo() {
  dir="$tmp/$1"; mkdir -p "$dir" && cd "$dir" || exit 2
  git init -q . && git config user.email t@example.com && git config user.name t
}
# both NAME WANT: runs --staged, commits, runs --all; both must exit WANT
both() {
  local name=$1 want=$2 staged all
  out=$(bash "$script" --staged 2>&1); staged=$?
  git commit -q -m init --no-verify
  out_all=$(bash "$script" --all 2>&1); all=$?
  if [ "$staged" = "$want" ] && [ "$all" = "$want" ]; then pass=$((pass + 1)); echo "PASS  $name"
  else fail=$((fail + 1)); echo "FAIL  $name (--staged exit $staged, --all exit $all, want $want)"; printf '%s\n%s\n' "$out" "$out_all" | sed 's/^/      /'; fi
}

# A binary file (a font, an image) without an identifier passes without a warning.
repo binary
printf 'OTTO\0\0\1 nothing to find \0\377\376\n' > font.otf && git add font.otf
both "binary file without an identifier passes" 0
if [ -z "$out$out_all" ]; then pass=$((pass + 1)); echo "PASS  binary file prints nothing"
else fail=$((fail + 1)); echo "FAIL  binary file prints nothing"; echo "$out$out_all" | sed 's/^/      /'; fi

# A NUL byte does not hide an identifier: such a file is read like any other.
repo nul
printf 'note\0 account %s\n' "$acct" > note.txt && git add note.txt
both "identifier in a file with a NUL byte" 1

# Text saved as UTF-16 is read.
repo utf16
printf 'account %s\n' "$acct" | iconv -f UTF-8 -t UTF-16 > wide.txt && git add wide.txt
both "identifier in a UTF-16 file" 1

# A file name git prints quoted (Hangul, a space) is read, and named as it is.
repo quoted
mkdir -p 문서 && printf 'ok\naccount %s\n' "$acct" > "문서/배포 메모.md" && git add -A
both "identifier in a file with a Hangul name" 1
if printf '%s\n' "$out" | grep -q '^문서/배포 메모.md:2: account-id$'; then pass=$((pass + 1)); echo "PASS  a Hangul file name is printed as it is"
else fail=$((fail + 1)); echo "FAIL  a Hangul file name is printed as it is"; echo "$out" | sed 's/^/      /'; fi

# A tracked file that cannot be read is an error, never a pass.
repo unreadable
printf 'clean\n' > a.txt && git add a.txt && git commit -q -m init --no-verify && chmod 000 a.txt
out=$(bash "$script" --all 2>&1); got=$?
chmod 644 a.txt
if [ "$got" = 2 ] && printf '%s\n' "$out" | grep -q 'a.txt'; then pass=$((pass + 1)); echo "PASS  an unreadable file stops the check"
else fail=$((fail + 1)); echo "FAIL  an unreadable file stops the check (exit $got, want 2)"; echo "$out" | sed 's/^/      /'; fi

echo "passed $pass, failed $fail"
[ "$fail" = 0 ]
