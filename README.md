# Vault Brain

Vault Brain is a local knowledge engine for Markdown vaults. It exposes search, note retrieval and graph navigation over MCP, with a CLI for indexing and evaluating retrieval. An AI assistant can use the returned notes and heading sections as sources for its answers. Each vault supplies its own content and `.brain/manifest.yaml`. Private vault data is not bundled.

**Status:** Developer alpha, version 0.2.0. The package is not published to npm. Each server process serves **one vault**; run separate processes for separate vaults. The [developer alpha issue](https://github.com/EMBLEM-NLP/vault-brain/issues/9) tracks the alpha gates.

<!-- verified-ecosystem-status:start -->
## Verified status

Evidence observed 2026-12-28.

| Capability | State | Evidence |
| --- | --- | --- |
| Developer alpha 0.2.0 | Verified offline or locally | Source installation and bundled sample checks passed. The runtime serves one vault per process. [source](https://github.com/EMBLEM-NLP/vault-brain/blob/9781764b1e9e53454ccab239929e46f87e8b7000/README.md) · [test](https://github.com/EMBLEM-NLP/vault-brain/actions/runs/50668084477) |
| Shared multi-vault routing | In development | The routing work requires explicit vault identity, pinned citations and cross-vault denial. [tracking](https://github.com/EMBLEM-NLP/vault-brain/issues/23) |
| OKF v0.3 read-only consumer | Verified offline or locally | The installed-package consumer gate passed for the pinned public and synthetic fixtures. [source](https://github.com/EMBLEM-NLP/vault-brain/commit/68611dab1738c393e5eb14b5bbd9f5fb0163c681) · [test](https://github.com/EMBLEM-NLP/vault-brain/actions/runs/49721163317) |
| Hosted read-only access | Blocked | The transport pilot awaits authorized staging and verified reads from each client. [tracking](https://github.com/EMBLEM-NLP/vault-brain/pull/65) |

### Public ecosystem

- GitHub Projects MCP. The pinned source contract declares 61 GitHub Projects tools and their input schemas. [Source](https://github.com/EMBLEM-NLP/gh-projects-mcp/blob/de67b82a881043a00cab93cd41957ba8cd982c44/contracts/tools.json)
<!-- verified-ecosystem-status:end -->

## Quick start

Use a current **Node.js 22 LTS** patch release (22.22.1 or later for the currently locked development dependencies), npm, Python 3 and a C/C++ toolchain for the native SQLite dependency when a prebuilt binary is unavailable.

```sh
git clone https://github.com/EMBLEM-NLP/vault-brain.git
cd vault-brain
npm ci
npm run index -- examples/sample-vault
npm run query -- examples/sample-vault "store a preset"
npm run eval -- examples/sample-vault examples/golden-queries.json --db
```

The bundled sample needs no credentials or submodules. Public CI verifies this path using the bundled sample. To run checks, use `npm run typecheck`, `npm run lint`, and `npm test`. Retrieval evaluation reports recall@k and mean reciprocal rank. The `--db` flag builds and evaluates the SQLite FTS5 index. Without it, evaluation uses the in-memory keyword retriever.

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

### Use an authorized Markdown vault

To index your own Markdown vault, provide its local path. Use the [vault manifest contract](docs/vault-contract.md) for manifest-backed vaults.

```sh
VAULT_DIR="/path/to/your-vault"
npm run index -- "$VAULT_DIR"
```

Point a separate MCP configuration at that vault to serve it alongside the bundled sample. Keep generated indexes and private content out of version control.

## What's available

| Area       | Current behavior                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------------------- |
| Retrieval  | `search`, `search_with_context`, `search_sections`, `get_note`, `list_facets`                            |
| Graph      | `neighbours`, `backlinks`, and `related` for resolved inline links. `relations` exposes typed edges.     |
| Write-back | MCP note writes are disabled pending the write-back expansion gate.                                      |
| Runtime    | `index`, `query`, `serve`, `eval`. `list_vaults` identifies the one vault served by the current process. |
| Storage    | Incremental index at `<vault>/.brain/vault-brain.sqlite`. Markdown files remain the source of truth.     |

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

## Retrieval benchmark

On 2027-01-01, a local read-only MCP server retrieved four fixed headings
from two bundled synthetic Markdown notes. Each path used one `k=1` search and
one `get_note` call per query.

| Retrieval path | Returned UTF-8 bytes | Checks passed |
| --- | ---: | --- |
| Note-first with graph context and whole notes | 10,031 | 4/4 expected notes and passages |
| Section-first with heading citations and passages | 3,564 | 4/4 exact headings and source passages |

Section-first returned 64.47% fewer bytes for these four queries. The two paths
return different evidence. This measurement covers the text returned by the
tools on this synthetic fixture.

![Four paired queries returned 10,031 bytes note-first and 3,564 bytes section-first](docs/benchmarks/retrieval-payload-total.svg)

![Paired response sizes in bytes for amber checksum, caption review, asset review and handoff inspection](docs/benchmarks/retrieval-payload-by-query.svg)

[Pinned fixture](https://github.com/EMBLEM-NLP/vault-brain/tree/85bec4479a35a8e6d32ccb28e8f1d1505f09bdfb/examples/tldw-okf) ·
[Method and exact per-query counts](docs/benchmarks/retrieval-payload.md) ·
[Machine-readable receipt](docs/benchmarks/retrieval-payload.json)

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
OKF support covers read-only consumption. Computation and attestation code
remains source material for retrieval.

## Developer-alpha gates

Track the gates under [issue #9](https://github.com/EMBLEM-NLP/vault-brain/issues/9):
[clean install](https://github.com/EMBLEM-NLP/vault-brain/issues/5),
[two-vault citations](https://github.com/EMBLEM-NLP/vault-brain/issues/6),
[OKF interoperability](https://github.com/EMBLEM-NLP/vault-brain/issues/7), and
[write-back](https://github.com/EMBLEM-NLP/vault-brain/issues/8).
Keep MCP note writes disabled until the
[write-back expansion gate](docs/writeback-gate.md) passes. Hybrid retrieval and
multi-vault serving are future work.

See [LICENSE](LICENSE) for usage and redistribution terms.
