# Vault Brain

Vault Brain is a local knowledge engine for Markdown vaults. It exposes search, note retrieval and graph navigation over MCP, with a CLI for indexing and evaluating retrieval. The engine lives here; each vault owns its content and its `.brain/manifest.yaml`. The grandMA2 manual vault is the first consumer. This is not a grandMA2 console controller.

**Status:** Developer alpha, version 0.2.0. The package is not published to npm. Each server process serves **one vault**; run separate processes for separate vaults. The [Runtime Engineering board](https://github.com/orgs/EMBLEM-NLP/projects/8) tracks the alpha gates.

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

The sample is included; it needs no credentials and no submodules. Public CI verifies this path without fetching the private manual. To run checks, use `npm run typecheck`, `npm run lint`, and `npm test`. Retrieval evaluation reports recall@k and mean reciprocal rank; add `--sections` for heading-level retrieval. No index means keyword search; a built index enables SQLite FTS5.

### Connect an MCP client

> **Read-only by default:** `serve` does not expose `write_note` or open the
> vault’s on-disk SQLite index. It searches in memory; use `--read-only` to make
> this explicit. This is an MCP process setting, not an operating-system sandbox
> or a restriction on other commands such as `index`.
>
> Enable writes only on a disposable copy with `serve <vault-root> --allow-writes`.
> The process uses the host account’s permissions, not per-caller authorization.
> A repeated title can still overwrite a note in that mode.

After installing dependencies, register a **stdio** server. Use absolute paths for the checkout and vault so the client's working directory does not affect startup. This Claude Code example uses the installed local loader instead of asking `npx` to resolve or download it:

```sh
ROOT="$(pwd -P)" # run from the vault-brain checkout
claude mcp add vault-brain -- node --import "$ROOT/node_modules/tsx/dist/loader.mjs" \
  "$ROOT/src/cli.ts" serve "$ROOT/examples/sample-vault" --read-only
```

In another MCP client, use `node` as the command and the same arguments. If the client cannot find Node, give it the absolute path to the Node executable. Confirm startup with `list_vaults`, then try `search_with_context` for “store a preset” and open the resulting note with `get_note`.

### Verify a heading citation

Run this from the checkout with the bundled sample. The checker finds the sample's **Syntax** section through MCP, compares
it with the source, and checks that a missing anchor and unrelated search return
no false citation:

```sh
node scripts/check-heading-citation.mjs examples/sample-vault \
  "store syntax" Keywords/Store.md key_keyword_store Syntax syntax
```

It prints a JSON receipt with `"status":"pass"` and the result rank, without
printing the source text. See [alpha validation](docs/alpha-validation.md) to
repeat this with separate disposable vault copies.

### Use the private grandMA2 vault

The sample and the private manual are separate. Only if your GitHub account already has access, initialize the pinned manual submodule and index it:

```sh
git submodule update --init -- vendor/grandma2-manual-vault
npm run index -- vendor/grandma2-manual-vault
npm run eval -- vendor/grandma2-manual-vault examples/golden-queries.vendor.json --db
```

Point a separate MCP configuration at that vault if you want to serve both. Don't commit a generated index or private content. A passing sample test does not prove the private vault was loaded.

## What's available

| Area       | Current behavior                                                                                                                                               |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Retrieval  | `search`, `search_with_context`, `search_sections`, `get_note`, `list_facets`                                                                                  |
| Graph      | `neighbours`, `backlinks`, and `related` for wikilinks; `relations` for typed edges derived from frontmatter                                                   |
| Write-back | `write_note` is available only with `--allow-writes`. Use a disposable vault; a repeated title can overwrite the same generated filename. |
| Runtime    | `index`, `query`, `serve`, `eval`; `list_vaults` identifies the one vault served by the current process                                                        |
| Storage    | Incremental index at `<vault>/.brain/vault-brain.sqlite`; Markdown files remain the source of truth                                                            |

See the [Vault Brain vault contract](docs/vault-contract.md) for manifest configuration and the [changelog](CHANGELOG.md) for release notes.

## Open Knowledge Format (OKF)

**Not currently OKF-conformant.** The default branch loads Vault Brain's own manifest-based Markdown format, not a standalone OKF bundle. Its manifest `spec_version: 1` is an internal schema version, not an OKF claim.

[PR #2](https://github.com/EMBLEM-NLP/vault-brain/pull/2) experiments with reading a subset of Markdown links from a manifest-configured vault. It is not merged and is not an OKF validator or exporter. Correct relative link handling, reserved files, and explicit versioned conformance tests are still needed. See the [runtime audit](docs/runtime-audit.md) for the earlier findings. The [OKF consumer acceptance gate](docs/okf-consumer-gate.md) pins v0.3. It is expected to fail on the current engine; no OKF support is implied.

## Developer-alpha gates

Track the gates under [issue #9](https://github.com/EMBLEM-NLP/vault-brain/issues/9):
[clean install](https://github.com/EMBLEM-NLP/vault-brain/issues/5),
[two-vault citations](https://github.com/EMBLEM-NLP/vault-brain/issues/6),
[OKF interoperability](https://github.com/EMBLEM-NLP/vault-brain/issues/7), and
[write-back](https://github.com/EMBLEM-NLP/vault-brain/issues/8).
Keep write-back limited to disposable vaults until the
[write-back expansion gate](docs/writeback-gate.md) passes. Hybrid retrieval and
multi-vault serving are future work.

See [LICENSE](LICENSE) for usage and redistribution terms.
