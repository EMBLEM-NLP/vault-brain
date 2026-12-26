# TL;DW direct MCP versus Cloudflare Code Mode

Reviewed candidate evidence for [Vault Brain Issue #24 — Compare direct MCP calls with Cloudflare Code Mode](https://github.com/EMBLEM-NLP/vault-brain/issues/24), using the completed [Issue #56 fixture](https://github.com/EMBLEM-NLP/vault-brain/issues/56). The exact public synthetic fixture originates from [PR #57](https://github.com/EMBLEM-NLP/vault-brain/pull/57), [bf4ceb0](https://github.com/EMBLEM-NLP/vault-brain/commit/bf4ceb05031df5a68adbbb7b74a953c765032515).

This is an executed local protocol comparison, not a hosted service, a native Codex/ChatGPT/Dot acceptance receipt, or a general multi-vault routing test. Neither route has live authorization, remote vault access, write-back, deployment or model invocation. The evidence bundle's original local comparison ran 2026-12-26 UTC.

## Exact pins

- Vault Brain source revision: `bf4ceb05031df5a68adbbb7b74a953c765032515`
- Exact fixture tree: `f24896ad2a623feb470dcfa28a634057da95f99b` (same tree on the reviewed current `vault-brain-p0` base `9781764b1e9e53454ccab239929e46f87e8b7000`)
- OKF v0.3: [spec revision 527e81a](https://github.com/open-knowledge-format/open-knowledge-format/blob/527e81aff55992be21507e97004286789126f88c/SPEC.md)
- Actual run: Node 24.24.0, Cloudflare Code Mode 0.5.7, outer MCP SDK 1.32.2, Miniflare 5.20261208.1, workerd 1.20261208.1. Source stdio MCP uses the pinned Vault Brain dependency lockfile. Installed runtime binaries are not included.
- Package lock retains the dependency graph from the [GH Projects local synthetic pilot](https://github.com/EMBLEM-NLP/gh-projects-mcp/tree/c0c9f875513985c155db24591460bbd2695bae51/pilot/cloudflare-code-mode). Root package metadata only is renamed for this fixture; no dependency versions changed.

## Reproduce in a fresh disposable workspace

From an authorized Vault Brain source checkout containing the pinned commit, install using the supported official Node distribution. The checked-in receipts are observations, not golden elapsed times. The scripts write fresh receipts in the scratch copy, never overwrite the reviewed artifacts in this directory.

```sh
repo="$(git rev-parse --show-toplevel)"
example="$repo/examples/tldw-code-mode-comparison"
scratch="$(mktemp -d)"
mkdir -p "$scratch/vault" "$scratch/code-mode"
git -C "$repo" archive bf4ceb05031df5a68adbbb7b74a953c765032515 \
  src package.json package-lock.json tsconfig.json examples/tldw-okf \
  | tar -x -C "$scratch/vault"
cp "$example/vault/direct.mjs" "$scratch/vault/"
cp "$example/code-mode/"{worker.mjs,compare.mjs,package.json,package-lock.json} "$scratch/code-mode/"
(cd "$scratch/vault" && npm ci && node direct.mjs)
(cd "$scratch/code-mode" && npm ci --ignore-scripts --no-audit --no-fund && node compare.mjs)
(cd "$example" && sha256sum -c SHA256SUMS)
sha256sum "$scratch/direct-receipt.json" "$scratch/code-mode-receipt.json"
```

Use synthetic inputs only. If a locked dependency cannot install or the local Worker runtime cannot start, retain the failure explicitly; do not substitute a simulated executor and call it native Worker acceptance. Do not expose the local fixture bridge as a remote endpoint.

The comparison launches a real read-only Vault Brain stdio MCP process over the exact pinned source and seven fixture files. Code Mode runs in an actual local Worker Loader via Miniflare; telemetry and development registry are disabled. The Worker callback uses a strictly allowlisted, loopback-only synthetic stdio bridge (same exact input tuples), not cached response replay. Generated JavaScript has no outbound network. No private root metadata appears in the receipts; the separate direct identity probe is counted but its local disk root is not retained. The process and Worker are disposed on both success and failure.

## Actual recorded result

The real direct MCP catalog contains ten read-only operations; write_note absent. One identity check plus eight native comparison calls produced the exact citation `guides/TL%3BDW#verify-the-amber-checksum`, distinct repeated headings `review-result` and `review-result-2`, typed ANCHOR_NOT_FOUND and NOTE_NOT_FOUND, and empty unrelated search.

The real Code Mode catalog exposed two outer tools, search and execute. It used one catalog search followed by one composed execute containing the same eight native backend calls; full decoded MCP result array was exactly equal to the direct baseline, including failures. The attempted write path and non-allowlisted read were denied; generated-code egress was blocked and the eight-call cap refused extra calls. The seven input hashes remained unchanged.

|Metric|Direct MCP|Code Mode outer|
|---|---:|---:|
|Model-facing calls, conceptual (no model invoked)|8|2 including discovery|
|Underlying real MCP comparison calls|8|8|
|JSON argument bytes|286|1000|
|JSON result-envelope bytes|5512|7088|
|Observed compared-call elapsed (ms)|9.118|68.504|

One cold local protocol sample, not model tokens, controlled benchmarking, hosted latency, or a claim of payload savings. Full results were deliberately retained to prove exact parity. The separate direct identity probe is not counted in either comparison. The read-only route is a synthetic fixture adapter, not multi-vault discovery. Keep #24 open for two-vault isolation/dedup, repeated warm controlled comparisons including focused output, and independently approved actual client acceptance. #56 remains complete for its original producer/consumer fixture acceptance; no deployment or permission broadening is asserted.


## All ten tool schemas and execution parity

The original focused eight-call comparison above remains unchanged. The follow-up `code-mode/all-10.mjs` enumerates the actual direct native tool manifest and injects its exact name/input schema into an actual Code Mode Worker. The two outer tools expose all ten native read schemas; exact tuple allowlisting still limits this fixture to synthetic arguments, not arbitrary client arguments.

Two executions used the original pinned source `bf4ceb05031df5a68adbbb7b74a953c765032515` and the reviewed current default source `9781764b1e9e53454ccab239929e46f87e8b7000`. Both used the same fixture tree and dependency lock. All ten reads returned successful native receipts; two expected error calls returned typed failures. One discovery plus three execution batches forwarded the same twelve calls. Names and the complete input schemas matched; full MCP payload envelopes matched exactly within each source revision, before removal of the local root string in the published receipt. The current source has added citation provenance to retrieval results, so equality is within each revision, not between revisions. Write, unknown route and out-of-scope input were denied, outbound network was blocked, and the per-execution eight-call quota was enforced. Seven fixture hashes were unchanged.

Extend the earlier scratch reproduction with `cp "$example/code-mode/"{all-10.mjs,all-worker.mjs} "$scratch/code-mode/"`, then run `(cd "$scratch/code-mode" && SOURCE_REVISION=bf4ceb05031df5a68adbbb7b74a953c765032515 node all-10.mjs)`. To reproduce the second observation, create a separate fresh scratch using the current pinned revision instead, and pass that matching SOURCE_REVISION. Fresh receipt is written to the scratch parent. A supplied revision label is not a self-authenticating source hash; the documented git archive pins the source. Historical receipts correspond to the original executed worker source before cosmetic lint annotations; reruns bundle the reviewed source.

All ten **current read-only tool operations** have fixture evidence; this does not imply exhaustive input-domain, live hosted client, multiple-vault/routing, production authorization or future write compliance. `list_vaults` still exposes a single served vault, not a multi-vault registry.
