#!/usr/bin/env bash
# Checks the public path: CloudFront, the VPC origin, the internal ALB, the Pods.
# Sends anonymous GET requests only. The CloudFront address is never printed.
set -u
# shellcheck disable=SC1091
. "$(dirname "${BASH_SOURCE[0]}")/deploy.sh"
load_env || exit 1

fails=0
pass() { echo "- [PASS] $*"; }
fail() { echo "- [FAIL] $*"; fails=$((fails + 1)); }

domain=$(stack_output "$EDGE_STACK" DistributionDomainName)
if [ -z "$domain" ]; then echo "deploy edge first: DistributionDomainName is missing" >&2; exit 1; fi
base="https://$domain"
cognito=$(stack_output "$CORE_STACK" CognitoDomain)
hide() { sed "s#$domain#<address>#g; s#$cognito#<cognito>#g"; }

# status <url> -> the HTTP status; header <name> <url> -> the value of one response header
status() { curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$1" 2>/dev/null; }
header() { curl -sS -o /dev/null -D - --max-time 20 "$2" 2>/dev/null | tr -d '\r' | awk -v name="$1" 'tolower($1) == tolower(name ":") { sub(/^[^:]*: */, ""); print; exit }'; }

echo "# cma-desk edge"
echo ""
echo "Run at $(date -u +%Y-%m-%dT%H:%M:%SZ). Stack status: $(stack_status "$EDGE_STACK")."
echo ""

# 1. the server answers through the whole path
code=$(status "$base/healthz")
if [ "$code" = 200 ]; then pass "/healthz answers 200 through CloudFront"; else fail "/healthz answers ${code:-nothing}"; fi

# 2. the API asks for a login and is never stored
code=$(status "$base/api/me")
cache=$(header cache-control "$base/api/me")
if [ "$code" = 401 ] && [ "$cache" = "no-store" ]; then
  pass "/api/me answers 401 with Cache-Control: no-store"
else
  fail "/api/me answers ${code:-nothing} with Cache-Control: '${cache:-none}'"
fi

# 3. the worker and the manifest are checked with the server on every load
for path in /sw.js /manifest.webmanifest; do
  code=$(status "$base$path")
  cache=$(header cache-control "$base$path")
  if [ "$code" = 200 ] && [ "$cache" = "no-cache" ]; then
    pass "$path answers 200 with Cache-Control: no-cache"
  else
    fail "$path answers ${code:-nothing} with Cache-Control: '${cache:-none}'"
  fi
done

# 4. a hashed file may be kept for good, and CloudFront keeps it
asset=$(curl -sS --max-time 20 "$base/" 2>/dev/null | grep -o '/assets/app-[A-Za-z0-9_-]*\.js' | head -1)
if [ -z "$asset" ]; then
  fail "the page names no /assets/app-*.js file"
else
  cache=$(header cache-control "$base$asset")
  case "$cache" in
    *immutable*) pass "the script under /assets/ answers with Cache-Control: $cache" ;;
    *) fail "the script under /assets/ answers with Cache-Control: '${cache:-none}'" ;;
  esac
  # the first requests may reach edge caches that do not have the file yet
  hit=""
  for _ in 1 2 3 4 5; do
    hit=$(header x-cache "$base$asset")
    case "$hit" in "Hit from cloudfront"|"RefreshHit from cloudfront") break ;; esac
  done
  case "$hit" in
    "Hit from cloudfront"|"RefreshHit from cloudfront") pass "a repeated request for it is served from the CloudFront cache" ;;
    *) fail "repeated requests for it: X-Cache '${hit:-none}'" ;;
  esac
fi

# 5. plain HTTP moves to HTTPS
redirect=$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 20 "http://$domain/" 2>/dev/null)
case "$redirect" in
  "301 https://$domain/"*) pass "an http:// request is redirected to https:// (301)" ;;
  *) fail "an http:// request: $(echo "${redirect:-no answer}" | hide)" ;;
esac

# 6. the login starts at Cognito and comes back to this address
location=$(header location "$base/auth/login")
code=$(status "$base/auth/login")
back=$(printf '%s' "$location" | grep -o 'redirect_uri=[^&]*' | head -1)
if [ "$code" = 302 ] && [[ "$location" == "https://$cognito/oauth2/authorize?"* ]] && [ "$back" = "redirect_uri=https%3A%2F%2F$domain%2Fauth%2Fcallback" ]; then
  pass "/auth/login answers 302 to the Cognito sign-in page, with this address as the callback"
else
  fail "/auth/login answers ${code:-nothing}: $(echo "${location:-no location}" | hide | cut -c1-120)"
fi

# 7. the page carries its content security policy
policy=$(header content-security-policy "$base/")
case "$policy" in
  *"default-src"*) pass "the page carries a Content-Security-Policy header" ;;
  *) fail "the page has no Content-Security-Policy header" ;;
esac

echo ""
if [ "$fails" = 0 ]; then echo "Result: all checks passed."; else echo "Result: $fails check(s) failed."; fi
[ "$fails" = 0 ]
