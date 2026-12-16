# OKF v0.3 release gate

Public release requires a passing consumer run from an installed Vault Brain
tarball. The gate pins [OKF v0.3 at revision 527e81a](https://github.com/open-knowledge-format/open-knowledge-format/blob/527e81aff55992be21507e97004286789126f88c/SPEC.md).
[Issue #7](https://github.com/EMBLEM-NLP/vault-brain/issues/7) tracks consumer
conformance. [Issue #56](https://github.com/EMBLEM-NLP/vault-brain/issues/56)
tracks the original, synthetic TL;DW.md bundle.

## Run

Use the repository's supported Node.js version and locked dependencies.

```sh
npm ci
npm run check:tldw-fixture
npm run check:okf
npm run build
```

The first check validates the fixture and records its file hashes. The second
exercises source-mode CLI and MCP. For release verification, build and pack the
candidate, install the tarball in an empty directory with production dependencies,
and supply its CLI entry point:

```sh
release_dir="$(mktemp -d)"
npm pack --pack-destination "$release_dir"
npm install --prefix "$release_dir/install" --omit=dev "$release_dir"/vault-brain-*.tgz
npm run --silent check:okf -- --cli "$release_dir/install/node_modules/vault-brain/dist/src/cli.js"
```

The gate copies bundles into a temporary directory and launches the actual CLI
and read-only stdio MCP from outside the checkout. Run it with public or
synthetic material. GitHub Actions keeps the installed-package receipt,
fixture receipt, and tarball SHA-256 even when checks fail.

## Packaged installation

The installed CLI and stdio MCP support Node 20, 22, and 24. Build the package
with the Node 22 version in the [checkout instructions](../README.md#quick-start).
The Linux release gate builds with Node 22 and then installs the tarball on
all three runtime lines. The `index` probe exercises native SQLite and FTS5.

With the selected runtime active, install the tarball in an empty directory
and copy the bundled sample into a disposable vault:

```sh
install_dir="$(mktemp -d)"
npm install --prefix "$install_dir" --omit=dev /absolute/path/to/vault-brain-0.2.0.tgz
candidate_node="$(command -v node)"
candidate_cli="$install_dir/node_modules/vault-brain/dist/src/cli.js"
cp -R "$install_dir/node_modules/vault-brain/examples/sample-vault" "$install_dir/sample"
"$candidate_node" "$candidate_cli" index "$install_dir/sample"
codex mcp add vault-brain-rc -- "$candidate_node" "$candidate_cli" serve "$install_dir/sample"
codex mcp get vault-brain-rc
```

In Codex, use `search_sections` with `store syntax`, then use `get_note` on
`key_keyword_store#syntax`. The expected citation is `Keywords/Store.md#syntax`.

To remove the local registration and installed package:

```sh
codex mcp remove vault-brain-rc
npm uninstall --prefix "$install_dir" vault-brain
```

| Exit | Receipt | Meaning |
| --- | --- | --- |
| 0 | `pass` | The engine controls, required consumer checks, and fixture checks passed. |
| 1 | `fail` | At least one required standalone or fixture check failed. |
| 2 | `error` | The engine controls or gate setup failed. |

## Coverage and contract

- Manifest-backed CLI and MCP are regression controls.
- Standalone bundle checks cover concept discovery, unknown types and keys,
  scalar tags, current verification, stale and malformed dates, and bundles
  with no root index. They check exact Markdown links and path fields,
  duplicate basenames, encoding, references, out-of-bundle targets, and
  symlink containment. The bundle-mode reader skips symlinks.
- CLI queries check the current concept snapshot after edits, including notes
  that become reserved or stop qualifying as concepts.
- The TL;DW.md producer check verifies original cues, frame evidence, internal
  links, and hashes independently. The consumer check verifies indexing and
  retrieval, copies an exact heading citation through MCP, distinguishes
  repeated headings by anchor, and expects a typed error for a missing anchor.
- The reader exposes raw source metadata and advisory lifecycle and trust
  signals. It does not evaluate metrics or execute an executor or attester.
  The release checks cover this read-only profile. Broader provenance and
  attestation workflows have their own acceptance criteria.

Fixtures and artifacts from this gate use no private grandMA2 content.
