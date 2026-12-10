#!/usr/bin/env bash
# Rebuild the README architecture figure (dark and light, SVG and 2x PNG) from arch.py.
# Needs uv, Node.js, Playwright's Chromium, and the NanumSquare and D2Coding fonts
# (set INFOKIT_FONTS to their folder when they are not installed system-wide).
set -euo pipefail
cd "$(dirname "$0")"

SLUG=01-detail-architecture
export PLAYWRIGHT_NODEJS_PATH="${PLAYWRIGHT_NODEJS_PATH:-$(command -v node)}"
if [ -z "${INFOKIT_FONTS:-}" ] && [ -d "$HOME/.local/share/infokit-fonts" ]; then
  export INFOKIT_FONTS="$HOME/.local/share/infokit-fonts"
fi
if [ ! -s .aws-icon-bundle ] || [ ! -f "$(cat .aws-icon-bundle)" ]; then
  echo "error: .aws-icon-bundle must hold the path of the AWS icon bundle (icons.json)." >&2
  echo "       Write it with: python3 <aws-infographic skill>/scripts/infokit.py --icons > .aws-icon-bundle" >&2
  exit 1
fi

uv run --no-project --with playwright==1.64.1 --with pillow python buildkit.py build "arch:$SLUG"

# The README embeds the 2x PNGs: reduce them to 256 colors so each file stays small.
uv run --no-project --with pillow python - "$SLUG" <<'PY'
import sys
from PIL import Image

for theme in ("dark", "light"):
    path = f"build/{sys.argv[1]}_16x9_{theme}.png"
    img = Image.open(path).convert("RGB")
    img.quantize(colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).save(path, optimize=True)
    print("quantized", path)
PY
