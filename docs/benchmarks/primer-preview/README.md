# Benchmark chart style preview

Review the current charts alongside a Primer-style option. The preview uses
the four fixed queries and two synthetic notes from draft PR #74.
[Current benchmark](https://github.com/EMBLEM-NLP/vault-brain/blob/4880156875602cfa3b87fcb31863e6092b91dd49/README.md#retrieval-benchmark) ·
[Benchmark receipt](https://github.com/EMBLEM-NLP/vault-brain/blob/4880156875602cfa3b87fcb31863e6092b91dd49/docs/benchmarks/retrieval-payload.json)

## Light comparison

[![Light theme side-by-side chart comparison, retrieval and citation checks, and local Code Mode evidence](comparison-light.png)](comparison-light.png)

## Dark comparison

[![Dark theme side-by-side chart comparison, retrieval and citation checks, and local Code Mode evidence](comparison-dark.png)](comparison-dark.png)

## SVG sources

| Visual | Light | Dark |
| --- | --- | --- |
| Total response size | [Light SVG](benchmark-total-primer-light.svg) | [Dark SVG](benchmark-total-primer-dark.svg) |
| Response size by query | [Light SVG](benchmark-by-query-primer-light.svg) | [Dark SVG](benchmark-by-query-primer-dark.svg) |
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
