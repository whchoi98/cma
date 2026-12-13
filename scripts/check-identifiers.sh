#!/usr/bin/env bash
# Fails when a file about to be committed holds an environment identifier
# (account ID, ARN with an account, CloudFront address, VPC resource ID, ...).
#
#   scripts/check-identifiers.sh --staged   files in the index (used by the pre-commit hook)
#   scripts/check-identifiers.sh --all      every tracked file
#
# Prints "file:line: pattern-name" for each hit and exits 1; exits 0 when clean.
set -u

mode=${1:---staged}
case "$mode" in
  --staged|--all) ;;
  *) echo "usage: $0 [--staged|--all]" >&2; exit 2 ;;
esac

# name<TAB>extended regex
patterns=$(cat <<'EOF'
account-id	(^|[^0-9])[0-9]{12}([^0-9]|$)
arn-with-account	arn:aws[a-z-]*:[a-z0-9-]*:[a-z0-9-]*:[0-9]{12}:
cloudfront-domain	(^|[^a-z0-9])[a-z0-9]{13,14}\.cloudfront\.net
security-group-id	(^|[^A-Za-z0-9])sg-[0-9a-f]{8,17}([^0-9a-f]|$)
subnet-id	(^|[^A-Za-z0-9])subnet-[0-9a-f]{8,17}([^0-9a-f]|$)
vpc-id	(^|[^A-Za-z0-9])vpc-[0-9a-f]{8,17}([^0-9a-f]|$)
prefix-list-id	(^|[^A-Za-z0-9])pl-[0-9a-f]{8,17}([^0-9a-f]|$)
internal-alb-name	internal-[a-z0-9-]+\.[a-z0-9-]+\.elb\.amazonaws\.com
cma-resource-id	(agent|sesn|memstore|memver|mem)_01[A-Za-z0-9]{18,}
cognito-pool-id	[a-z]{2}-[a-z]+-[0-9]_[A-Za-z0-9]{9}([^A-Za-z0-9]|$)
cognito-domain	[a-z0-9-]+\.auth\.[a-z0-9-]+\.amazoncognito\.com
agentcore-runtime-id	(cma_desk_runner|seoul_opendata_mcp|seoul_workshop_mcp)-[A-Za-z0-9]{10}([^A-Za-z0-9]|$)
agentcore-gateway-url	[a-z0-9-]+\.gateway\.bedrock-agentcore\.[a-z0-9-]+\.amazonaws\.com
iam-unique-id	(^|[^A-Z0-9])(AROA|AIDA|AKIA|ASIA|AGPA|ANPA)[A-Z0-9]{16,}
EOF
)

# Documentation values that are safe to commit: the example account IDs, and the example access
# key ID that the fixtures of the secret-scan hook tests hold (tests/fixtures/, tests/hooks/).
allow='111122223333|123456789012|AKIAIOSFODNN7EXAMPLE'

# Files that are not searched. Font files are named here because their tables look like
# digit runs once NUL bytes are dropped; a text file beside them is still read.
skip() {
  case "$1" in
    package-lock.json|*/package-lock.json) return 0 ;;
    web/ui/fonts/*.woff2|runner/fonts/*.otf) return 0 ;;
    web/ui/icons/*.png) return 0 ;;
  esac
  return 1
}

# --staged reads what is in the index, --all reads the working tree
read_file() {
  if [ "$mode" = "--staged" ]; then
    git show ":$1"
  elif [ -L "$1" ]; then
    readlink -- "$1"
  else
    cat -- "$1"
  fi
}

# Names are listed NUL-separated (-z): without it git prints a name that has Hangul or a
# space in quotes, and the file behind such a name was never read.
list_files() {
  if [ "$mode" = "--staged" ]; then
    git diff --cached --name-only --diff-filter=ACMR -z
  else
    git ls-files -z
  fi
}

scratch=$(mktemp)
trap 'rm -f "$scratch"' EXIT

hits=0
errors=0
while IFS= read -r -d '' file; do
  [ -n "$file" ] || continue
  skip "$file" && continue
  # tracked, but deleted in the working tree
  if [ "$mode" != "--staged" ] && [ ! -e "$file" ] && [ ! -L "$file" ]; then continue; fi
  # Every file is searched as bytes with its NUL bytes dropped, so a stray NUL or a UTF-16
  # encoding does not hide an identifier. A file that cannot be read is an error.
  read_file "$file" 2>/dev/null | LC_ALL=C tr -d '\000' | LC_ALL=C sed -E "s/($allow)/EXAMPLE-ACCOUNT/g" > "$scratch"
  if [ "${PIPESTATUS[0]}" != 0 ]; then
    echo "check-identifiers: cannot read $file" >&2
    errors=$((errors + 1))
    continue
  fi
  while IFS=$'\t' read -r name regex; do
    [ -n "$name" ] || continue
    found=$(LC_ALL=C grep -n -a -E -e "$regex" "$scratch" | cut -d: -f1)
    for line in $found; do
      echo "$file:$line: $name"
      hits=$((hits + 1))
    done
  done <<< "$patterns"
done < <(list_files)

if [ "$hits" -gt 0 ]; then
  echo "check-identifiers: $hits hit(s). Move real values to infra/env.local.sh." >&2
  exit 1
fi
if [ "$errors" -gt 0 ]; then
  echo "check-identifiers: $errors file(s) could not be read, so the check is not complete." >&2
  exit 2
fi
exit 0
