#!/usr/bin/env python3
"""Turn a Markdown report into one self-contained HTML file.

    python3 /mnt/skills/seoul-report/report.py --md report.md --out report.html

Understands headings, paragraphs, lists, pipe tables, links (http and https only), **bold** and
`code`. Everything else, raw HTML included, is shown as text. The output has no script.
Standard library only.
"""
import argparse
import html
import re
import sys

STYLE = """
:root { color-scheme: light dark; }
body { font-family: "NanumSquareOTF", "NanumSquare", "나눔스퀘어", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif;
       line-height: 1.7; margin: 0; padding: 32px 5vw; }
h1 { font-size: 1.7rem; margin: 0 0 1rem; }
h2 { font-size: 1.3rem; margin: 2rem 0 0.6rem; }
h3, h4, h5, h6 { font-size: 1.05rem; margin: 1.4rem 0 0.4rem; }
table { border-collapse: collapse; margin: 1rem 0; }
th, td { border: 1px solid #8884; padding: 6px 12px; text-align: left; }
th { background: #8882; }
code { font-family: "D2Coding", ui-monospace, monospace; background: #8882; padding: 1px 4px; }
a { color: inherit; }
"""

LINK = re.compile(r"\[([^\]\n]+)\]\(([^)\s]+)\)")
BOLD = re.compile(r"\*\*([^*\n]+)\*\*")
CODE = re.compile(r"`([^`\n]+)`")
ORDERED = re.compile(r"^\d+[.)]\s+")
TABLE_RULE = re.compile(r"^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$")


def inline(text):
    """Escape `text`, then turn links, bold and code into tags."""
    out = []
    position = 0
    for match in LINK.finditer(text):
        out.append(marks(text[position:match.start()]))
        label, target = match.group(1), match.group(2)
        if target.lower().startswith(("http://", "https://")):
            out.append(f'<a href="{html.escape(target, quote=True)}" rel="noopener noreferrer">{marks(label)}</a>')
        else:
            # not a web link (javascript:, data:, a file path): keep it as plain text
            out.append(marks(match.group(0)))
        position = match.end()
    out.append(marks(text[position:]))
    return "".join(out)


def marks(text):
    escaped = html.escape(text, quote=False)
    escaped = CODE.sub(lambda m: f"<code>{m.group(1)}</code>", escaped)
    return BOLD.sub(lambda m: f"<strong>{m.group(1)}</strong>", escaped)


def cells(line):
    line = line.strip()
    if line.startswith("|"):
        line = line[1:]
    if line.endswith("|"):
        line = line[:-1]
    return [cell.strip() for cell in line.split("|")]


def convert(markdown):
    lines = markdown.replace("\r\n", "\n").split("\n")
    out = []
    index = 0
    while index < len(lines):
        line = lines[index]
        stripped = line.strip()
        if not stripped:
            index += 1
            continue

        heading = re.match(r"^(#{1,6})\s+(.*)$", stripped)
        if heading:
            level = len(heading.group(1))
            out.append(f"<h{level}>{inline(heading.group(2).strip())}</h{level}>")
            index += 1
            continue

        if "|" in stripped and index + 1 < len(lines) and TABLE_RULE.match(lines[index + 1]):
            out.append("<table>")
            out.append("<thead><tr>" + "".join(f"<th>{inline(c)}</th>" for c in cells(stripped)) + "</tr></thead>")
            out.append("<tbody>")
            index += 2
            while index < len(lines) and "|" in lines[index] and lines[index].strip():
                out.append("<tr>" + "".join(f"<td>{inline(c)}</td>" for c in cells(lines[index])) + "</tr>")
                index += 1
            out.append("</tbody>")
            out.append("</table>")
            continue

        bullet = stripped.startswith(("- ", "* "))
        if bullet or ORDERED.match(stripped):
            tag = "ul" if bullet else "ol"
            out.append(f"<{tag}>")
            while index < len(lines):
                item = lines[index].strip()
                if tag == "ul" and item.startswith(("- ", "* ")):
                    out.append(f"<li>{inline(item[2:].strip())}</li>")
                elif tag == "ol" and ORDERED.match(item):
                    out.append(f"<li>{inline(ORDERED.sub('', item, count=1))}</li>")
                else:
                    break
                index += 1
            out.append(f"</{tag}>")
            continue

        paragraph = []
        while index < len(lines) and lines[index].strip():
            current = lines[index].strip()
            if re.match(r"^#{1,6}\s+", current) or current.startswith(("- ", "* ")) or ORDERED.match(current):
                break
            if "|" in current and index + 1 < len(lines) and TABLE_RULE.match(lines[index + 1]):
                break
            paragraph.append(current)
            index += 1
        out.append("<p>" + inline(" ".join(paragraph)) + "</p>")
    return "\n".join(out)


def title_of(markdown):
    for line in markdown.split("\n"):
        match = re.match(r"^#\s+(.*)$", line.strip())
        if match:
            return match.group(1).strip()
    return "Report"


def main():
    parser = argparse.ArgumentParser(description="Turn a Markdown report into one HTML file.")
    parser.add_argument("--md", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    try:
        with open(args.md, encoding="utf-8") as source:
            markdown = source.read()
    except (OSError, UnicodeDecodeError) as error:
        print(f"report.py: cannot read {args.md}: {error}", file=sys.stderr)
        sys.exit(2)

    page = (
        '<!DOCTYPE html>\n<html lang="ko">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        f"<title>{html.escape(title_of(markdown))}</title>\n<style>{STYLE}</style>\n</head>\n<body>\n"
        f"{convert(markdown)}\n</body>\n</html>\n"
    )
    try:
        with open(args.out, "w", encoding="utf-8") as target:
            target.write(page)
    except OSError as error:
        print(f"report.py: cannot write {args.out}: {error}", file=sys.stderr)
        sys.exit(2)
    print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
