#!/usr/bin/env python3
"""Count pinned MCP response text locally and render the token review chart."""

import argparse
from hashlib import sha256
from html import escape
from importlib.metadata import version
import json
from pathlib import Path
from xml.etree import ElementTree

import tiktoken


RECEIPT_COMMIT = "4880156875602cfa3b87fcb31863e6092b91dd49"
RECEIPT_PATH = "docs/benchmarks/retrieval-payload.json"
RECEIPT_SHA256 = "138a0d4ee8982d7d75d98c444771a3daf1084a6b2cdf68a43bea33c7d425be62"
TOKENIZER_VERSION = "0.12.0"
ENCODING = "o200k_base"
VOCABULARY_URL = "https://openaipublic.blob.core.windows.net/encodings/o200k_base.tiktoken"
VOCABULARY_SHA256 = "446a9538cb6c348e3516120d7c08b09f57c36495e2acfffe59a5bf8b0cfb1a2d"
GALLERY = Path(__file__).resolve().parent
SVG = "{http://www.w3.org/2000/svg}"
WIDTH = 384
AXIS_LEFT = 17
AXIS_WIDTH = 303


def count_block(block, tokenizer):
    text = block["text"]
    data = text.encode("utf-8")
    digest = sha256(data).hexdigest()
    if digest != block["sha256"] or len(data) != block["bytes"]:
        raise ValueError("Stored response text does not match the receipt")
    return {"tool": block["tool"], "textSha256": digest, "tokens": len(tokenizer.encode_ordinary(text))}


def measure(path):
    source = path.read_bytes()
    if sha256(source).hexdigest() != RECEIPT_SHA256:
        raise ValueError("Expected the pinned benchmark receipt from draft PR #74")
    if version("tiktoken") != TOKENIZER_VERSION:
        raise ValueError(f"Install tiktoken=={TOKENIZER_VERSION}")
    receipt = json.loads(source)
    # This registered encoding checks its vocabulary against the published SHA-256.
    tokenizer = tiktoken.get_encoding(ENCODING)
    rows = []
    for row in receipt["results"]:
        counts = {"query": row["query"]}
        for path_name, key in (("noteFirst", "note"), ("sectionFirst", "section")):
            responses = [count_block(block, tokenizer) for block in row[key]]
            counts[path_name] = {"tokens": sum(x["tokens"] for x in responses), "responses": responses}
        rows.append(counts)

    controls = []
    for block in receipt["negative"]:
        if json.loads(block["text"]) != []:
            raise ValueError("Expected an empty no-match response")
        controls.append(count_block(block, tokenizer))

    return {
        "schemaVersion": 1,
        "sourceReceipt": {"revision": RECEIPT_COMMIT, "path": RECEIPT_PATH, "sha256": RECEIPT_SHA256},
        "tokenizer": {
            "package": "tiktoken",
            "version": TOKENIZER_VERSION,
            "encoding": ENCODING,
            "vocabularyUrl": VOCABULARY_URL,
            "vocabularySha256": VOCABULARY_SHA256,
            "operation": "encode_ordinary",
        },
        "measurement": "Tokenize each exact MCP tool response text block separately, then sum by query and path.",
        "corpus": {"indexedNotes": receipt["corpus"]["indexedNotes"], "queries": len(rows)},
        "queries": rows,
        "noMatchControl": {
            "query": receipt["negative"][0]["arguments"]["query"],
            "hitsPerPath": 0,
            "includedInTotals": False,
            "responses": controls,
        },
        "totals": {
            "responsesPerPath": receipt["totals"]["callsPerPath"],
            "noteFirstTokens": sum(row["noteFirst"]["tokens"] for row in rows),
            "sectionFirstTokens": sum(row["sectionFirst"]["tokens"] for row in rows),
        },
    }


def text(x, y, value, *, size=13, weight=400, color="foreground", anchor="start"):
    return (f'<text x="{x}" y="{y}" class="{color}" font-size="{size}" '
            f'font-weight="{weight}" text-anchor="{anchor}">{escape(str(value))}</text>')


def bar(x, y, width, height, color):
    return f'<rect x="{x}" y="{y}" width="{width}" height="{height}" rx="3" class="{color}"/>'


def chart(data, theme):
    template = ElementTree.parse(GALLERY / f"benchmark-by-query-primer-{theme}.svg").getroot()
    if template.attrib["width"] != str(WIDTH):
        raise ValueError("The review gallery chart width has changed")
    style = template.find(SVG + "style").text
    family = escape(template.find(SVG + "g").attrib["font-family"], quote=True)
    rows = [(row["query"], row["noteFirst"]["tokens"], row["sectionFirst"]["tokens"])
            for row in data["queries"]]
    maximum = max(max(note, section) for _, note, section in rows)
    unit = 10 ** (len(str(max(1, maximum // 4))) - 1)
    step = next(n * unit for n in (1, 2, 5, 10) if n * unit * 4 >= maximum)
    limit = ((maximum + step - 1) // step) * step
    first = 98
    gap = 58
    axis_y = first + (len(rows) - 1) * gap + 46
    height = axis_y + 50
    title = "Tool-payload tokens by query"
    description = " ".join(
        f"{query}. Note-first {note:,} tokens. Section-first {section:,} tokens."
        for query, note, section in rows
    )
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{height}" '
        f'viewBox="0 0 {WIDTH} {height}" role="img" aria-labelledby="title desc">',
        f'<title id="title">{title}</title>',
        f'<desc id="desc">{escape(description)} Counts use o200k_base on returned MCP text.</desc>',
        f'<style>{style}</style>',
        f'<rect x="0.5" y="0.5" width="{WIDTH-1}" height="{height-1}" rx="6" class="surface"/>',
        f'<g font-family="{family}">',
        text(16, 29, title, size=18, weight=600),
        text(16, 50, f'{ENCODING} | {data["corpus"]["queries"]} queries on '
             f'{data["corpus"]["indexedNotes"]} synthetic notes', size=12, color="muted"),
        bar(16, 67, 10, 10, "note"), text(32, 77, "Note-first", size=12, weight=600),
        bar(134, 67, 10, 10, "section"), text(150, 77, "Section-first", size=12, weight=600),
    ]
    for i, (query, note, section) in enumerate(rows):
        y = first + i * gap
        for tick in range(0, limit + 1, step):
            x = AXIS_LEFT + tick * AXIS_WIDTH // limit
            parts.append(f'<path d="M{x} {y+14}v32" class="grid"/>')
        parts.append(text(17, y + 8, query, weight=600))
        for j, (color, value) in enumerate((("note", note), ("section", section))):
            width = value * AXIS_WIDTH // limit
            top = y + 16 + j * 16
            parts.append(bar(AXIS_LEFT, top, width, 11, color))
            parts.append(text(AXIS_LEFT + width + 6, top + 10, f"{value:,}", size=12, weight=600))
    parts.append(f'<path d="M{AXIS_LEFT} {axis_y}h{AXIS_WIDTH}" class="axis"/>')
    for tick in range(0, limit + 1, step):
        x = AXIS_LEFT + tick * AXIS_WIDTH // limit
        parts.append(text(x, axis_y + 16, f"{tick:,}", size=11, color="muted", anchor="middle"))
    parts.append(text(WIDTH // 2, axis_y + 36, "Returned MCP tool-text tokens", size=12,
                      color="muted", anchor="middle"))
    return ("\n".join(parts + ["</g>", "</svg>", ""])).encode("utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("receipt", type=Path, help="Pinned benchmark receipt from draft PR #74")
    parser.add_argument("--check", action="store_true", help="Verify checked-in artifacts byte for byte")
    args = parser.parse_args()
    data = measure(args.receipt)
    artifacts = {
        "tool-payload-token-receipt.json": (json.dumps(data, indent=2) + "\n").encode("utf-8"),
        **{f"tool-payload-tokens-{theme}.svg": chart(data, theme) for theme in ("light", "dark")},
    }
    for filename, value in artifacts.items():
        target = GALLERY / filename
        if args.check:
            if target.read_bytes() != value:
                raise SystemExit(f"Stored artifact differs from the pinned replay: {filename}")
        else:
            target.write_bytes(value)
        print(f"{filename} {sha256(value).hexdigest()}")


if __name__ == "__main__":
    main()
