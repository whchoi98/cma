"""Builds the fixed-width web fonts of the screen from the D2Coding originals.

The terminal area needs Latin, the box and symbol characters a terminal prints, and every
Hangul syllable at exactly two cells. D2Coding is a reserved font name (SIL OFL 1.1), so the
subsets carry the family name "CMA Desk Mono".

Usage:
    uv run --with fonttools --with brotli python scripts/build-fonts.py <source dir> web/ui/fonts

<source dir> holds D2Coding.ttf and D2CodingBold.ttf (npm package @kfonts/d2coding, folder src/).
"""
from __future__ import annotations

import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

FAMILY = "CMA Desk Mono"
KEPT_NAMES = (0, 13, 14)  # copyright, license, license URL


def ranges(*pairs: tuple[int, int]) -> list[int]:
    return [code for first, last in pairs for code in range(first, last + 1)]


LATIN = ranges((0x20, 0x7E), (0xA0, 0xFF), (0x2010, 0x2027), (0x2030, 0x203E))
# arrows, math, technical, enclosed numbers, box drawing, blocks, shapes, symbols, dingbats,
# CJK punctuation, Hangul jamo, unit squares (㎡, ㎍, ℃ sit in these) and full-width forms
SYMBOLS = ranges(
    (0x2070, 0x209F), (0x20A0, 0x20BF), (0x2100, 0x214F), (0x2190, 0x21FF), (0x2200, 0x22FF),
    (0x2300, 0x23FF), (0x2460, 0x24FF), (0x2500, 0x257F), (0x2580, 0x259F), (0x25A0, 0x25FF),
    (0x2600, 0x26FF), (0x2700, 0x27BF), (0x3000, 0x303F), (0x3131, 0x318E), (0x3300, 0x33FF),
    (0xFF01, 0xFF5E),
)
HANGUL = ranges((0xAC00, 0xD7A3))

# The bold face holds Latin and arrows only. Bold Hangul and symbols come from the regular
# face, which the stylesheet lists again under a second family name.
FACES = (
    ("D2Coding.ttf", "CMADeskMono-Regular.woff2", "Regular", LATIN + SYMBOLS + HANGUL),
    ("D2CodingBold.ttf", "CMADeskMono-Bold.woff2", "Bold", LATIN + ranges((0x2190, 0x21FF))),
)


def build(source: Path, target: Path, style: str, unicodes: list[int]) -> None:
    font = TTFont(source)
    options = subset.Options()
    options.layout_features = []
    options.name_IDs = ["*"]
    options.notdef_outline = True
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=unicodes)
    subsetter.subset(font)

    names = font["name"]
    names.names = [record for record in names.names if record.nameID in KEPT_NAMES]
    postscript = f"{FAMILY.replace(' ', '')}-{style}"
    for name_id, value in ((1, FAMILY), (2, style), (4, f"{FAMILY} {style}"), (6, postscript)):
        names.setName(value, name_id, 3, 1, 0x409)

    font.flavor = "woff2"
    font.save(target)


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__)
        return 2
    source_dir, target_dir = Path(sys.argv[1]), Path(sys.argv[2])
    target_dir.mkdir(parents=True, exist_ok=True)
    for source, target, style, unicodes in FACES:
        build(source_dir / source, target_dir / target, style, unicodes)
        print(f"{target}: {(target_dir / target).stat().st_size} bytes")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
