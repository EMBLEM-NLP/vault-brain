# Benchmark chart style preview

Review the current charts alongside a Primer-style option. The preview uses
the four fixed queries and two synthetic notes from draft PR #74.
[Current benchmark](https://github.com/EMBLEM-NLP/vault-brain/blob/4880156875602cfa3b87fcb31863e6092b91dd49/README.md#retrieval-benchmark) ·
[Benchmark receipt](https://github.com/EMBLEM-NLP/vault-brain/blob/4880156875602cfa3b87fcb31863e6092b91dd49/docs/benchmarks/retrieval-payload.json)

## Light comparison

[![Light theme side-by-side chart comparison, retrieval and citation checks, and local Code Mode evidence](comparison-light.png)](comparison-light.png)

## Dark comparison

[![Dark theme side-by-side chart comparison, retrieval and citation checks, and local Code Mode evidence](comparison-dark.png)](comparison-dark.png)

## Tool-payload tokens by query

These counts use `tiktoken==0.12.0` with the pinned `o200k_base` vocabulary.
Each recorded MCP tool response text block was counted separately. The totals
cover eight responses per path over four fixed queries on two synthetic notes.
[Token receipt](tool-payload-token-receipt.json)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="tool-payload-tokens-dark.svg">
  <img alt="Note-first and section-first MCP tool-payload token counts for four queries. The exact counts are listed in the table below." src="tool-payload-tokens-light.svg">
</picture>

| Query | Note-first tokens | Section-first tokens |
| --- | ---: | ---: |
| amber checksum | 753 | 309 |
| caption review result | 752 | 238 |
| asset review result | 752 | 268 |
| inspect the handoff | 467 | 270 |
| **Total** | **2,724** | **1,085** |

The separate no-match query returned zero hits and one tool-payload token on
each path. The table covers returned tool text. End-to-end model usage uses a
separate measurement that includes prompts, tool schemas, and every turn.

<details>
<summary>Reproduce the counts and check the charts</summary>

```sh
scratch=$(mktemp -d)
curl -fsS https://raw.githubusercontent.com/EMBLEM-NLP/vault-brain/4880156875602cfa3b87fcb31863e6092b91dd49/docs/benchmarks/retrieval-payload.json \
  -o "$scratch/retrieval-payload.json"
python3 -m venv "$scratch/python"
"$scratch/python/bin/python" -m pip install --only-binary=:all: 'tiktoken==0.12.0'
TIKTOKEN_CACHE_DIR="$scratch/tokenizer-cache" "$scratch/python/bin/python" -I -B docs/benchmarks/primer-preview/render-tool-payload-tokens.py \
  "$scratch/retrieval-payload.json" --check
```

The tokenizer checks the public vocabulary checksum. Counting runs locally on
the pinned response text.

</details>

## SVG sources

| Visual | Light | Dark |
| --- | --- | --- |
| Total response size | [Light SVG](benchmark-total-primer-light.svg) | [Dark SVG](benchmark-total-primer-dark.svg) |
| Response size by query | [Light SVG](benchmark-by-query-primer-light.svg) | [Dark SVG](benchmark-by-query-primer-dark.svg) |
| Tool-payload tokens by query | [Light SVG](tool-payload-tokens-light.svg) | [Dark SVG](tool-payload-tokens-dark.svg) |
| Retrieval and citation checks | [Light SVG](retrieval-citation-checks-light.svg) | [Dark SVG](retrieval-citation-checks-dark.svg) |
| Local Code Mode evidence | [Light SVG](local-code-mode-evidence-light.svg) | [Dark SVG](local-code-mode-evidence-dark.svg) |

The retrieval panel records four of four expected notes and passages for
note-first and four of four exact headings and passages for section-first.
The separate no-match query returned zero hits on both paths.

The Code Mode panel reports two local synthetic comparisons using Cloudflare
Worker Loader with Vault Brain over stdio. The original comparison forwarded
the same eight native operations through eight direct calls and two outer
Code Mode calls. The follow-up exercised 10 read schemas through four outer
calls and 12 native calls, with 10 successful reads and two expected errors.
[Code Mode draft PR #72](https://github.com/EMBLEM-NLP/vault-brain/pull/72) ·
[Original receipt](https://github.com/EMBLEM-NLP/vault-brain/blob/a353334a4dd46f0a1e722fe8f1cb6ec327936426/examples/tldw-code-mode-comparison/receipts/code-mode-receipt.json) ·
[Follow-up receipt](https://github.com/EMBLEM-NLP/vault-brain/blob/a353334a4dd46f0a1e722fe8f1cb6ec327936426/examples/tldw-code-mode-comparison/receipts/all-10-current-receipt.json)
