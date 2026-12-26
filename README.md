# Vault Brain

Vault Brain is a local knowledge engine for Markdown vaults. It exposes search, note retrieval and graph navigation over MCP, with a CLI for indexing and evaluating retrieval. An AI assistant can use the returned notes and heading sections as sources for its answers. Each vault supplies its own content and `.brain/manifest.yaml`. The grandMA2 manual vault is the first consumer. This is not a grandMA2 console controller.

**Status:** Developer alpha, version 0.2.0. The package is not published to npm. Each server process serves **one vault**; run separate processes for separate vaults. The [Project #8 — Runtime Engineering](https://github.com/orgs/EMBLEM-NLP/projects/8) tracks the alpha gates.

## Capability and evidence status

The default branch contains a local CLI and read-only stdio Model Context Protocol (MCP) server. The four CLI commands and ten MCP tools below are the implemented interfaces. A separate published SDK/API, multi-vault service catalog, remotely authorized runtime, and cross-client acceptance have not been established.

| Surface | Evidence and limits |
| --- | --- |
| Local stdio MCP | One explicitly selected local vault per process; ten read-only tools. `list_vaults` is a local identity probe, not cross-vault routing. |
| Cloudflare Code Mode | [Draft PR #72 — Compare pinned TL;DW Vault Brain retrieval with actual local Code Mode](https://github.com/EMBLEM-NLP/vault-brain/pull/72), [candidate commit 07c0aba](https://github.com/EMBLEM-NLP/vault-brain/commit/07c0abab976a9f7b0008e19fca9d2a180a8e6f18), contains actual local Worker Loader/stdio comparisons on the same seven-file public synthetic fixture. Both source revisions tested all ten read schemas and their successful payloads, plus two typed failures; unknown/write/out-of-scope requests were denied, egress was blocked, quota enforced, fixture hashes unchanged. One discovery and three execution batches forwarded twelve underlying read calls. This is candidate fixture evidence, not a deployed adapter, hosted-client proof, exhaustive argument coverage, or a general token/latency claim. |
| Streamable HTTP | [Draft PR #65 — Pilot authenticated read-only Streamable HTTP transport](https://github.com/EMBLEM-NLP/vault-brain/pull/65) is an experimental local loopback candidate with synthetic tests; no remote deployment or production authorization is established. |
| Codex, Claude Code, ChatGPT and Dot | The local setup examples below are not evidence of actual registration, invocation or independent live acceptance. Managed Codex Cloud and other remote clients require their own verified configuration and receipts. |

Multi-vault routing, authorized discovery and shared versioned contracts remain tracked by [Issue #22 — Evaluate multi-vault routing and Code Mode](https://github.com/EMBLEM-NLP/vault-brain/issues/22), [Issue #24 — Compare direct MCP calls with Cloudflare Code Mode](https://github.com/EMBLEM-NLP/vault-brain/issues/24), and [Issue #26 — Define versioned SDK, CLI and MCP contracts](https://github.com/EMBLEM-NLP/vault-brain/issues/26).

**Security boundary:** read-only is not authorization. The local runtime assumes an operator-selected, trusted corpus. `list_vaults` includes a local filesystem root and `get_note` includes source frontmatter. Keep private or untrusted remote exposure disabled until loader confinement, opaque authorized vault identities, per-note retrieval/graph/facet scope, sanitized bounded outputs and independently verified authentication/denials are established. Do not accept arbitrary client filesystem roots, execute note content or bypass the write-back gate. Tool discovery and annotations alone are not authorization.

## Quick start

Use a current **Node.js 22 LTS** patch release (22.22.1 or later for the currently locked development dependencies), npm, Python 3 and a C/C++ toolchain for the native SQLite dependency when a prebuilt binary is unavailable. Node 22 is the tested checkout/continuous integration (CI) target; the package engine declaration is not a verified compatibility matrix. Use matching native SQLite binaries for the selected Node version.

```sh
git clone https://github.com/EMBLEM-NLP/vault-brain.git
cd vault-brain
npm ci
npm run index -- examples/sample-vault
npm run query -- examples/sample-vault "store a preset"
npm run eval -- examples/sample-vault examples/golden-queries.json --db
```

The bundled sample needs no credentials or submodules. Public CI verifies this path without fetching the private manual. To run checks, use `npm run typecheck`, `npm run lint`, and `npm test`. Retrieval evaluation reports recall@k and mean reciprocal rank. The `--db` flag builds and evaluates the SQLite FTS5 index. Without it, evaluation uses the in-memory keyword retriever.

### Connect an MCP client

> **Read-only MCP:** `serve` loads one vault into memory for search, note lookup,
> and graph traversal. The server leaves vault files and SQLite indexes untouched.
> MCP note writes are disabled pending the [write-back expansion gate](docs/writeback-gate.md).
> The CLI can still build and use a SQLite FTS5 index for `index`, `query`, and `eval --db`.

### Prepare the local server

Use the bundled sample or a disposable vault copy for the first connection.
After the Quick Start above, set absolute paths from the repository root so
startup works from any working directory.

```sh
ROOT="$(pwd -P)"
NODE="$(command -v node)"
LOADER="$ROOT/node_modules/tsx/dist/loader.mjs"
CLI="$ROOT/src/cli.ts"
VAULT="$ROOT/examples/sample-vault"
```

For any local **stdio** client, set the command to the absolute Node path in
`NODE` and pass `--import`, the loader path, the CLI path, `serve`, and the
vault path as separate arguments. This uses the checkout's installed loader.
The `--read-only` flag is optional.

### Codex

```sh
codex mcp add vault-brain -- "$NODE" --import "$LOADER" "$CLI" serve "$VAULT"
codex mcp get vault-brain
```

In a local Codex session, use `/mcp` to check discovery. The IDE can use the same
stdio command and arguments in its MCP settings.
[Codex MCP setup](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

### Claude Code

```sh
claude mcp add vault-brain -- "$NODE" --import "$LOADER" "$CLI" serve "$VAULT"
claude mcp list
```

In either client, call `list_vaults` to confirm you opened the sample vault.
Run `search_with_context` for “store a preset,” then use `get_note` on a
returned note ID. Use the exact heading check below to verify a citation.

### Verify a heading citation

Run this from the checkout after installing dependencies. The checker finds the
sample's **Syntax** section through MCP and compares it with the source. It also
checks for an explicit missing-anchor error and an empty unrelated search.

```sh
node scripts/check-heading-citation.mjs examples/sample-vault \
  "store syntax" Keywords/Store.md key_keyword_store Syntax syntax
```

It prints a JSON receipt with `"status":"pass"` and the result rank, without
printing the source text. See [alpha validation](docs/alpha-validation.md) to
repeat this with separate disposable vault copies.

For heading-level evaluation, use `--sections` with a vault configured for
`retrieval.chunk: by-heading`. Label exact headings in `expected_section_ids`
using the `noteId#anchor` returned by `search_sections`. The evaluator uses
`expected_ids` for note-level targets and accepts section IDs there in existing
section-only golden files. In both modes, `expected_parent` checks the outgoing
parent relation of the top result's note.

Mark unsupported queries with `"no_answer": true` and empty target lists. An
empty target list for the selected mode is also treated as a no-answer control.
The report counts controls with zero hits in `rejection_rate` and computes
recall and mean reciprocal rank over queries with expected hits.

The bundled section fixture covers the **Syntax** heading and an unsupported
query. Run it with in-memory retrieval and with SQLite FTS5.

```sh
npm run eval -- examples/sample-vault examples/golden-sections.json --sections
npm run eval -- examples/sample-vault examples/golden-sections.json --db --sections
```

### Use the private grandMA2 vault

The sample and the private manual are separate. Only if your GitHub account already has access, initialize the pinned manual submodule and index it:

```sh
git submodule update --init -- vendor/grandma2-manual-vault
npm run index -- vendor/grandma2-manual-vault
npm run eval -- vendor/grandma2-manual-vault examples/golden-queries.vendor.json --db
```

Point a separate MCP configuration at that vault if you want to serve both. Don't commit a generated index or private content. A passing sample test does not prove the private vault was loaded.

## What's available

| Area       | Current behavior                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------------------- |
| Retrieval  | `search`, `search_with_context`, `search_sections`, `get_note`, `list_facets`                            |
| Graph      | `neighbours`, `backlinks`, and `related` for resolved inline links. `relations` exposes typed edges.     |
| Write-back | MCP note writes are disabled pending the write-back expansion gate.                                      |
| Runtime    | `index`, `query`, `serve`, `eval`. `list_vaults` identifies the one vault served by the current process. |
| Storage    | Incremental index at `<vault>/.brain/vault-brain.sqlite`. Markdown files remain the source of truth.     |

### Offline manual ingestion and exact citations

[Merged PR #70 — Preserve imported manual structure and cite exact retrieval results](https://github.com/EMBLEM-NLP/vault-brain/pull/70) integrated the offline HTML manual snapshot pipeline and exact identifier/heading retrieval. The importer preserves supported headings, code, tables and procedures, and warns rather than guessing unsupported structures. `search_sections` returns a stable internal heading ID and a `citationScope` (`original-fragment`, `page` or `internal-note`), with optional `sourceUrl`. Pass the exact ID to `get_note`; verified snapshot fragment provenance requires the associated mapping and matching hashes. These local hashes detect drift, not original-source authenticity. See [offline HTML manual snapshots](docs/html-manual-import.md). Do not publish private source files or derived notes without authorization.

### Graph links

Set `links.style` in the vault manifest to `wikilink` for `[[Keywords/Store]]`
or `commonmark` for inline links such as `[Store](Keywords/Store.md)`. The graph
uses one inline link style per vault. With `commonmark`, an optional double-quoted
link title supplies the relation kind, as in
`[Store](Keywords/Store.md "cross-ref")`. Both styles also support typed edges
from manifest-configured frontmatter.

CommonMark support covers a subset of inline links. The resolver checks the
vault-relative path, then tries case-insensitive path and basename matches.
Graph links connect whole notes, with any fragment on the target dropped. If a
note links to the same target more than once, the first resolved link supplies
any title-based relation.

See the [Vault Brain vault contract](docs/vault-contract.md) for manifest configuration and the [changelog](CHANGELOG.md) for release notes.

### Retain execution evidence

Use `npm run audit:execution` to capture a fresh indexing, CLI/MCP retrieval,
golden-query and OKF audit with timestamps, source hashes and actual failures.
Run `npm run audit:verify` separately to check the resulting bundle's integrity.
See the [execution evidence contract](docs/execution-evidence.md) for arguments,
artifact meanings, privacy boundaries and the distinction between execution and
independent verification. Public CI retains evidence for the bundled sample.

## Open Knowledge Format (OKF)

Vault Brain accepts standalone [OKF v0.3](docs/okf-consumer-gate.md) bundles
in the CLI and read-only stdio MCP. Direct the existing commands at the
bundle root:

```sh
npm run index -- examples/tldw-okf/bundle
npm run query -- examples/tldw-okf/bundle "amber checksum"
npm run serve -- examples/tldw-okf/bundle
```

Vaults with `.brain/manifest.yaml` use the existing Vault Brain manifest and
its configured link rules. In standalone bundles, Markdown links and OKF
path fields resolve from the containing file or the bundle root. Concept IDs
use URI-encoded paths without the `.md` suffix. Search sections returns the
exact ID to pass to `get_note`, including its heading anchor.
For standalone bundles, `query` searches the current in-memory concept snapshot.
Use `index` or `eval --db` to build a SQLite index.

The [release gate](docs/okf-consumer-gate.md) checks the installed package
with a synthetic baseline and the [TL;DW.md fixture](examples/tldw-okf/README.md).
OKF support covers the tested read-only consumer profile, not a general producer, executor, attester or trust-verification service. Computation and attestation code remains source material for retrieval.

## Developer-alpha gates

Track the gates under [issue #9](https://github.com/EMBLEM-NLP/vault-brain/issues/9):
[clean install](https://github.com/EMBLEM-NLP/vault-brain/issues/5),
[two-vault citations](https://github.com/EMBLEM-NLP/vault-brain/issues/6),
[OKF interoperability](https://github.com/EMBLEM-NLP/vault-brain/issues/7), and
[write-back](https://github.com/EMBLEM-NLP/vault-brain/issues/8).
Keep MCP note writes disabled until the
[write-back expansion gate](docs/writeback-gate.md) passes. Hybrid retrieval and multi-vault serving are future work. The [historical runtime audit](docs/runtime-audit.md) describes an older baseline; its pre-OKF and pre-CommonMark limitations are not the current capability register.

See [LICENSE](LICENSE) for usage and redistribution terms.
