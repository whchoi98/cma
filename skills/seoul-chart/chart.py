#!/usr/bin/env python3
"""Draw one chart from a CSV file.

    python3 /mnt/skills/seoul-chart/chart.py --csv data.csv --x 동 --y 유동인구 \
        --title "동별 유동 인구" --out chart.png [--kind bar|barh|line] [--ylabel 명]

The font and the backend come from the tool runner image (NanumSquareOTF, Agg).
Exits 2 with a one-line reason and writes nothing when the input cannot be charted.
"""
import argparse
import sys

import pandas as pd
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

MAX_ROWS = 200


def die(message):
    print(f"chart.py: {message}", file=sys.stderr)
    sys.exit(2)


def main():
    parser = argparse.ArgumentParser(description="Draw one chart from a CSV file.")
    parser.add_argument("--csv", required=True)
    parser.add_argument("--x", required=True, help="column for the categories or the x axis")
    parser.add_argument("--y", required=True, help="numeric column to plot")
    parser.add_argument("--title", required=True)
    parser.add_argument("--out", required=True, help="PNG path to write")
    parser.add_argument("--kind", choices=["bar", "barh", "line"], default="bar")
    parser.add_argument("--ylabel", default=None)
    args = parser.parse_args()

    try:
        table = pd.read_csv(args.csv, thousands=",")
    except (OSError, ValueError, pd.errors.ParserError) as error:
        die(f"cannot read {args.csv}: {error}")

    for column in (args.x, args.y):
        if column not in table.columns:
            die(f"no column '{column}'. Columns: {', '.join(map(str, table.columns))}")
    if table.empty:
        die("the CSV has no rows")
    if len(table) > MAX_ROWS:
        die(f"{len(table)} rows is too many for one chart; aggregate to {MAX_ROWS} or fewer first")

    values = pd.to_numeric(table[args.y], errors="coerce")
    if values.isna().all():
        die(f"column '{args.y}' has no numbers")
    labels = table[args.x].astype(str)

    width = min(max(6.4, 0.5 * len(table)), 16)
    figure, axes = plt.subplots(figsize=(width, 4.8))
    if args.kind == "bar":
        axes.bar(labels, values, color="#2f6f9f")
    elif args.kind == "barh":
        axes.barh(labels, values, color="#2f6f9f")
        axes.invert_yaxis()
    else:
        axes.plot(labels, values, color="#2f6f9f", marker="o")
    axes.set_title(args.title)
    value_label = args.ylabel or args.y
    if args.kind == "barh":
        axes.set_xlabel(value_label)
    else:
        axes.set_ylabel(value_label)
        if len(table) > 8:
            plt.setp(axes.get_xticklabels(), rotation=45, ha="right")
    axes.grid(axis="x" if args.kind == "barh" else "y", alpha=0.3)
    for side in ("top", "right"):
        axes.spines[side].set_visible(False)

    try:
        figure.savefig(args.out, format="png")
    except OSError as error:
        die(f"cannot write {args.out}: {error}")
    print(f"wrote {args.out} ({len(table)} rows, {args.kind})")


if __name__ == "__main__":
    main()
