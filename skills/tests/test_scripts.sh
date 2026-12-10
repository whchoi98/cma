#!/usr/bin/env bash
# Runs the skills' scripts inside the tool runner image, as the user tools run as (65534).
#   bash skills/tests/test_scripts.sh            uses the newest local cma-desk-runner image
#   RUNNER_IMAGE=<image> bash skills/tests/test_scripts.sh
set -u

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
skills=$(cd "$here/.." && pwd)
image=${RUNNER_IMAGE:-$(docker images --format '{{.Repository}}:{{.Tag}}' | grep -E '(^|/)cma-desk-runner:' | grep -v ':<none>' | head -1)}
if [ -z "$image" ]; then echo "no cma-desk-runner image found; build it with runner/build.sh" >&2; exit 2; fi

work=$(mktemp -d)
chmod 777 "$work"
trap 'rm -rf "$work"' EXIT

pass=0
fail=0
ok() { pass=$((pass + 1)); echo "PASS  $1"; }
no() { fail=$((fail + 1)); echo "FAIL  $1"; [ -n "${2:-}" ] && echo "$2" | sed 's/^/      /'; }
run() { docker run --rm --user 65534:65534 --entrypoint /bin/sh -v "$skills:/mnt/skills:ro" -v "$work:/work" "$image" -c "$1" 2>&1; }

cat > "$work/data.csv" <<'EOF'
동,유동인구,점포수
성수동,31200,410
연남동,28400,365
망원동,19800,240
EOF

cat > "$work/report.md" <<'EOF'
# 성수동 상권 요약

유동 인구가 가장 많은 곳은 **성수동**입니다. 자료는 [서울 열린데이터광장](https://data.seoul.go.kr/)에서 가져왔습니다.

## 동별 비교

- 성수동: 31,200명
- 연남동: 28,400명

| 동 | 유동 인구 |
| --- | --- |
| 성수동 | 31,200 |
| 연남동 | 28,400 |

<script>alert(1)</script>

[위험한 링크](javascript:alert(1))
EOF

# chart.py
out=$(run 'python3 /mnt/skills/seoul-chart/chart.py --csv /work/data.csv --x 동 --y 유동인구 --title "동별 유동 인구" --out /work/chart.png')
if [ $? = 0 ] && [ -s "$work/chart.png" ] && [ "$(head -c 4 "$work/chart.png" | tail -c 3)" = "PNG" ]; then
  ok "chart.py writes a PNG from a Korean CSV"
else
  no "chart.py writes a PNG from a Korean CSV" "$out"
fi

out=$(run 'python3 /mnt/skills/seoul-chart/chart.py --csv /work/data.csv --x 동 --y 없는컬럼 --title t --out /work/none.png')
if [ $? != 0 ] && [ ! -e "$work/none.png" ] && echo "$out" | grep -q "없는컬럼"; then
  ok "chart.py names a missing column and writes nothing"
else
  no "chart.py names a missing column and writes nothing" "$out"
fi

# report.py
out=$(run 'python3 /mnt/skills/seoul-report/report.py --md /work/report.md --out /work/report.html')
status=$?
html="$work/report.html"
if [ $status = 0 ] && [ -s "$html" ]; then ok "report.py writes an HTML file"; else no "report.py writes an HTML file" "$out"; fi
if grep -q '<h1>성수동 상권 요약</h1>' "$html" 2>/dev/null; then ok "report has the h1"; else no "report has the h1"; fi
if grep -q '<table>' "$html" 2>/dev/null && grep -q '<td>31,200</td>' "$html"; then ok "report has the table"; else no "report has the table"; fi
if grep -q '<li>성수동: 31,200명</li>' "$html" 2>/dev/null; then ok "report has the list"; else no "report has the list"; fi
if grep -q '<a href="https://data.seoul.go.kr/"' "$html" 2>/dev/null; then ok "an https link becomes an anchor"; else no "an https link becomes an anchor"; fi
if ! grep -qi '<script' "$html" 2>/dev/null && grep -q '&lt;script&gt;' "$html"; then ok "raw HTML is escaped, no script tag"; else no "raw HTML is escaped, no script tag"; fi
if [ -s "$html" ] && ! grep -qi 'href="javascript:' "$html" && grep -q '위험한 링크' "$html"; then ok "a javascript: link is not an anchor"; else no "a javascript: link is not an anchor"; fi
if grep -q '<strong>성수동</strong>' "$html" 2>/dev/null; then ok "bold text is marked"; else no "bold text is marked"; fi

echo "passed $pass, failed $fail"
[ "$fail" = 0 ]
