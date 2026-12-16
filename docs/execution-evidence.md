# Execution evidence contract

An agent's narrative cannot substitute for an execution receipt. This contract
records a **fresh run**; it cannot recover or authenticate a missing historical
run. Earlier claims without their logs remain **REPORTED — EXECUTION UNVERIFIED**.

## Run and check a bundle

Use the repository's supported Node.js runtime and installed locked dependencies.
Point the runner at a disposable copy: indexing creates or updates that copy's
`.brain/vault-brain.sqlite`. The output directory must be new and outside the vault.

```sh
npm run audit:execution -- \
  --vault /absolute/path/to/vault-copy \
  --out /absolute/path/to/new-execution-audit \
  --queries /absolute/path/to/golden-queries.json \
  --sources /absolute/path/to/source-manifest.json
npm run audit:verify -- /absolute/path/to/new-execution-audit
```

`--sources` is optional. The query file must be a nonempty array using the existing
`GoldenQuery` format: `query`, nonempty `expected_ids`, optional `k` (1–50), and
optional `expected_parent`. Queries are not changed to improve a score.
`--timeout-ms` defaults to 30000 for each CLI command/MCP call (maximum 120000).

The runner captures CLI indexing and queries, actual MCP searches and top-note
responses, golden-query evaluation, and the existing OKF consumer baseline. It
records a unique run ID, UTC timestamps, the engine commit and working-tree state,
runtime source hashes, caller-supplied source provenance, and input content hashes.
Indexed note IDs and links are read from the actual SQLite index and reconciled
with the input inventory. Input-file counts alone are never called indexed counts.

| Runner exit | Meaning |
| ---: | --- |
| 0 | Capture completed and the executed checks succeeded. This does not mean independent verification. |
| 1 | Capture completed with failed checks or blocked operations; inspect their actual receipts. |
| 2 | The audit harness could not complete. A bundle is retained when initialization was possible. |

The separate verifier returns zero only when required files, hashes, command
streams and request/result links are consistent. It checks each index, evaluation
and OKF classification against its recorded outcome. Its JSON result explicitly says
`results_independently_verified: false` and reports the captured execution's own
classification. A valid bundle can document a failed audit.
`--require-success index,query,mcp` additionally requires successful executions
for those operation kinds. Index success also requires successful document
reconciliation, unique note IDs and paths, consistent counts and hashed inputs.
Claimed retrieval values must match the successful SDK responses and their
query/command/channel links. A successful MCP session requires search coverage
for each query and the corresponding top-note response when hits exist.
Adding `eval` requires the **CLI** golden expectations to pass; adding `okf`
requires that compatibility baseline to pass. The verifier reports the CLI
golden outcome separately from recall/MRR computed over captured MCP hit IDs.
These are receipt consistency and captured ranking checks, not independent
semantic or citation verification. The verifier also compares CLI evaluation
and OKF JSON to their captured stdout, recomputes golden recall and MRR from
the recorded IDs, checks the inventory digest and explicit input stability,
checks recorded Git revision/state against their command output when present,
and requires a successful MCP session to identify the indexed vault and note
count. Redacted output that cannot be reconciled is not accepted as success.
Passing structural checks never authenticates an independently resealed,
internally coherent fabrication.

## Source provenance

The optional source manifest is JSON containing:

```json
{
  "repositories": [
    {"role": "documentation-vault", "url": "https://github.com/OWNER/REPOSITORY", "commit": "FULL_COMMIT_SHA"}
  ],
  "documents": [
    {"path": "Reference/Example.md", "url": "https://docs.example.org/reference", "captured_at": null, "sha256": "IMPORTED_FILE_SHA256"}
  ]
}
```

These fields are **declared metadata**, not fresh HTTP captures or independently
authenticated repository revisions. Record a snapshot's import time separately
from an upstream page's capture date. Unknown capture dates stay `null`; never
invent them. A supplied document hash must match the imported bytes. For an exact
reproduction use a committed engine revision and independently pinned source
snapshots; hashes of dirty working files identify bytes but do not preserve the
uncommitted source itself.

## Required artifacts

| Artifact | Evidence retained |
| --- | --- |
| `run-manifest.json` | Run identity, scope, timestamps, source revisions/hashes, terminal operation classifications and limitations. |
| `environment.json` | Observed runtime/OS versions and executable; no environment dump. |
| `commands.jsonl` | Correlated command requests/results, argv arrays, cwd, timestamps, actual exits/signals/errors, stream offsets and hashes. |
| `stdout.log`, `stderr.log` | Redacted process output. Command receipts identify the exact byte ranges. |
| `indexed-documents.json` | Hashed inputs, observed SQLite note IDs/paths and links, or an explicit failure/unavailability reason. |
| `retrieval-queries.jsonl` | Exact query set and expected IDs used for this run. |
| `retrieval-results.jsonl` | CLI output references plus actual MCP results/passages, linked to query and invocation IDs. |
| `mcp-call-trace.jsonl` | Actual SDK `callTool` requests and responses/errors, with correlated IDs and UTC timestamps. |
| `okf-conformance.json` | Actual existing harness JSON, exit code, required/control/diagnostic check distinctions, and scope. |
| `test-results.json` | Actual golden metrics and explicit assertions; zero CLI exit alone cannot pass missed expected IDs. |
| `SHA256SUMS` | SHA-256 of every other published artifact's final bytes. It excludes itself. |

The MCP trace is captured at the SDK tool-call boundary, not as a raw protocol
wire dump. Parseable JSON text blocks are normalized after structured redaction
to make their values comparable to the recorded retrieval results; malformed
responses are retained as failures. The SDK does not expose the child process exit code: that field stays
`null` with `exit_code_observed: false`; successful client shutdown never invents a
zero exit. The server's stderr is captured. The existing OKF script's JSON receipt
is retained, but its internal fixture subprocesses and MCP calls are not separately
traced by this first implementation. The JSON preserves this limitation.

## Classifications

| Classification | Required meaning |
| --- | --- |
| `PROPOSED` | Work described before execution. |
| `REPORTED` | Execution claimed without sufficient available evidence. |
| `EXECUTED` | Invocation and its result were captured; assess the separate outcome. |
| `VERIFIED` | Results were independently checked against explicit expectations. Cite the validation receipt. |
| `REPRODUCED` | A separate execution reproduced a declared result. Cite both run IDs and comparison. |
| `BLOCKED` | A prerequisite prevented the operation; preserve the reason. |
| `FAILED` | Captured execution or an explicit result assertion failed. Preserve the actual error/exit. |

The runner never assigns `VERIFIED` or `REPRODUCED` to itself. An OKF compatibility
failure remains failed even when evidence capture and checksums are valid. A fresh
run never changes the historical classification of an unrecovered execution.

## Privacy, integrity and CI

Output is created with private filesystem permissions where supported. Child
processes receive only an allowlist of environment variables. Known credential
patterns and configured secret environment values are redacted **before** any
receipt is written. Stream chunks are joined before redaction; an output-limit
overflow withholds the affected stream completely. Redaction is not a guarantee
that arbitrary private content is safe to publish.

Private vault bodies, retrieval excerpts, source paths and MCP responses stay in
the private bundle. Never commit them or attach them to a public PR. Public CI uses
only `examples/sample-vault`; it uploads the bundle with `always()` after capture,
including failed receipts. The CI evidence gate requires successful sample
indexing, CLI queries, MCP execution and golden expectations. The known OKF failure
remains an explicit failed receipt; this gate does not claim full conformance or
silently upgrade its status. CI artifacts are retained for 14 days. Export a bundle
to approved durable storage before expiry if it must support a historical claim.

Checksum verification detects changed/missing artifacts, unsafe paths, symlinks,
duplicate checksum entries and missing command links. It is not a cryptographic
attestation of authorship: a person able to replace every file can reseal a bundle.
Preserve the GitHub Actions run or other trusted storage reference when making an
authenticity claim.
