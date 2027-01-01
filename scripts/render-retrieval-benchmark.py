#!/usr/bin/env python3
"""Render the two README graphs from the captured MCP response text."""

import argparse
import hashlib
from html import escape
import json
from pathlib import Path


BENCHMARK_DIR = Path(__file__).resolve().parents[1] / "docs" / "benchmarks"
COLORS = ("#365e98", "#08776c")
WIDTH = 720
AXIS_LEFT = 206
AXIS_WIDTH = 424


def byte_count(response):
    payload = response["text"].encode("utf-8")
    if (len(payload) != response["bytes"] or
            hashlib.sha256(payload).hexdigest() != response["sha256"]):
        raise ValueError("Response text differs from its byte count or hash")
    return len(payload)


def measured_pairs(receipt):
    if receipt["schemaVersion"] != 1:
        raise ValueError("Unknown retrieval receipt version")
    rows = []
    for row in receipt["results"]:
        counts = []
        for path, tool in (("note", "search_with_context"), ("section", "search_sections")):
            search, fetch = row[path]
            if (search["tool"] != tool or fetch["tool"] != "get_note" or
                    search["arguments"] != {"query": row["query"], "k": 1}):
                raise ValueError("Unexpected measured request")
            counts.append(byte_count(search) + byte_count(fetch))
        rows.append((row["query"], *counts))

    if not rows:
        raise ValueError("The benchmark needs at least one paired observation")
    for result in receipt["negative"]:
        byte_count(result)
        if json.loads(result["text"]) != []:
            raise ValueError("Expected an empty no-match response")
    note = sum(row[1] for row in rows)
    section = sum(row[2] for row in rows)
    totals = {"queries": len(rows), "callsPerPath": len(rows) * 2,
              "noteBytes": note, "sectionBytes": section}
    if totals != receipt["totals"]:
        raise ValueError("Recomputed totals differ from the receipt")
    return rows, note, section


def tick_step(maximum):
    unit = 10 ** (len(str(max(1, maximum // 4))) - 1)
    return next(multiplier * unit for multiplier in (1, 2, 5, 10)
                if multiplier * unit * 4 >= maximum)


def label(x, y, value, *, size=13, anchor="start", bold=False):
    weight = ' font-weight="600"' if bold else ""
    return (f'<text x="{x}" y="{y}" font-size="{size}" text-anchor="{anchor}"'
            f'{weight}>{escape(str(value))}</text>')


def svg_chart(title, subtitle, rows):
    largest = max(max(note, section) for _, note, section in rows)
    step = tick_step(largest)
    limit = ((largest + step - 1) // step) * step
    axis_bottom = 108 + len(rows) * 57
    height = axis_bottom + 53
    description = ". ".join(
        f"{name}. Note-first {note:,} bytes, section-first {section:,} bytes"
        for name, note, section in rows
    ) + "."
    lines = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {WIDTH} {height}" '
        f'width="{WIDTH}" height="{height}" role="img" aria-labelledby="title desc">',
        f'<title id="title">{escape(title)}</title>',
        f'<desc id="desc">{escape(description)}</desc>',
        f'<rect x="1" y="1" width="{WIDTH - 2}" height="{height - 2}" rx="12" '
        'fill="#f8fafc" stroke="#d7e1ec"/>',
        '<g font-family="Arial, sans-serif" fill="#182a40">',
        label(24, 35, title, size=23, bold=True),
        label(24, 58, subtitle, size=13),
        f'<rect x="24" y="76" width="12" height="12" rx="2" fill="{COLORS[0]}"/>',
        label(43, 86, "Note-first", bold=True),
        f'<rect x="136" y="76" width="12" height="12" rx="2" fill="{COLORS[1]}"/>',
        label(155, 86, "Section-first", bold=True),
    ]
    for tick in range(0, limit + 1, step):
        x = AXIS_LEFT + tick * AXIS_WIDTH // limit
        lines.append(f'<path d="M{x} 102V{axis_bottom}" stroke="#c9d6e5"/>')
        lines.append(label(x, axis_bottom + 18, f"{tick:,}", size=12, anchor="middle"))
    for index, (name, note, section) in enumerate(rows):
        y = 110 + index * 57
        lines.append(label(24, y + 25, name, bold=True))
        for side, (color, value) in enumerate(zip(COLORS, (note, section))):
            top = y + side * 20
            width = value * AXIS_WIDTH // limit
            lines.append(f'<rect x="{AXIS_LEFT}" y="{top}" width="{width}" height="14" rx="2" fill="{color}"/>')
            lines.append(label(AXIS_LEFT + width + 7, top + 12, f"{value:,}", size=12, bold=True))

    lines.append(f'<path d="M{AXIS_LEFT} {axis_bottom}h{AXIS_WIDTH}" stroke="#8094ad"/>')
    lines.append(label(AXIS_LEFT + AXIS_WIDTH // 2, axis_bottom + 37,
                       "Returned MCP tool text (UTF-8 bytes)", anchor="middle"))
    return ("\n".join([*lines, "</g>", "</svg>", ""])).encode("utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--receipt", type=Path, default=BENCHMARK_DIR / "retrieval-payload.json")
    parser.add_argument("--output-dir", type=Path, default=BENCHMARK_DIR)
    parser.add_argument("--check", action="store_true", help="Compare the existing SVG files byte for byte")
    args = parser.parse_args()
    receipt = json.loads(args.receipt.read_bytes())
    rows, note, section = measured_pairs(receipt)
    date = receipt["observedOn"]
    notes = receipt["corpus"]["indexedNotes"]
    subtitle = f"{len(rows)} paired queries on {notes} synthetic notes  |  {date}"
    outputs = {
        "retrieval-payload-total.svg": svg_chart("Total MCP response size", subtitle, [("All queries", note, section)]),
        "retrieval-payload-by-query.svg": svg_chart("MCP response size by query", subtitle, rows),
    }
    for filename, content in outputs.items():
        path = args.output_dir / filename
        if args.check:
            if path.read_bytes() != content:
                raise SystemExit(f"Generated chart differs from {path.name}")
        else:
            path.write_bytes(content)
        print(f"{path.name} {hashlib.sha256(content).hexdigest()}")


if __name__ == "__main__":
    main()
