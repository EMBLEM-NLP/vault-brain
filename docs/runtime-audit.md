# Vault Brain runtime audit

Scope: default branch `vault-brain-p0` at `c5ee984`, plus [PR #2](https://github.com/EMBLEM-NLP/vault-brain/pull/2) at `eac99ba` for the experimental Markdown-link reader. The README refactor does not change runtime behavior.

## Dead code and incomplete behavior

| Finding | Impact | Disposition |
| --- | --- | --- |
| Runtime module reachability | All 12 tracked TypeScript source modules are reachable from the CLI through static imports. CLI, MCP handlers, tests and Git hooks reference the main code paths. | No production module proven dead. Do not delete registered handlers, test fixtures, hook scripts or documentation indexes on the basis of an import-only scan. |
| Manifest switches without runtime consumers | `links.style`, `links.resolution`, `taxonomy.moc_glob`, and `retrieval.embed_text` are not consulted by the default runtime. The wiki-style resolver runs regardless; embeddings are not implemented. | Treat these as unsupported or reserved configuration, not active features. Check downstream manifests before removing fields. PR #2 starts using `links.style`. |
| Frontmatter and relation contract | The manifest declares `frontmatter.all`, `frontmatter.by_type`, and relation `from`/`to` types. The loader does not enforce those constraints, and write validation only checks basic inputs and the destination taxonomy. | Document the gap; tighten validation with fixtures before advertising a schema-enforced write path. |
| Write-back and lifecycle | The generated note path derives from the title, and writing the same path replaces the file. A DB upsert does not rebuild the in-memory graph. | Use disposable or backed-up vaults; treat safe overwrite handling and graph refresh as separate runtime work. |
| Toolchain | The current lockfile resolves `lint-staged` to a version requiring Node >=22.22.1. The old README advertised Node 20+ for development. | Use a current Node 22 patch release for a fresh checkout. The README does not claim a separately verified production Node support matrix. |

## OKF verdict: not conformant

Compare the historical [OKF v0.1](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/ee67a5ca27044ebe7c38385f5b6cffc2305a9c1a/okf/SPEC.md#9-conformance) target with the newer [OKF v0.3](https://github.com/open-knowledge-format/open-knowledge-format/blob/527e81aff55992be21507e97004286789126f88c/SPEC.md#11-conformance) rules. These are separate from Vault Brain's own manifest version.

- **Bundle intake:** A standalone OKF bundle without `.brain/manifest.yaml` cannot load. The default loader also indexes reserved `index.md` and `log.md` as notes, assigns types to files that lack one, and treats malformed YAML as body text. It does not diagnose OKF bundle structure or version.
- **Links:** Default runtime graph extraction uses Obsidian wikilinks. The PR #2 parser adds a subset of inline Markdown links. Its fallback can pick another note with the same basename instead of resolving a link against its source directory. Synthetic checks against its parser/resolver showed a sibling link and a root-relative link selecting the wrong note, a missing path selecting an existing note, a percent-encoded filename not resolving, reference links being ignored and link-like inline code becoming an edge. A titled link after a plain link to the same target can also lose its typed relation; link titles as relation labels are a Vault Brain extension, not proof of OKF conformance.
- **Writing and metadata:** The writer emits the engine's own frontmatter and wikilinks; it is not an OKF exporter. No v0.3 conformance suite establishes version, freshness, or trust handling.

### Acceptance gate

1. Pin one upstream OKF version. Load a valid synthetic bundle with no engine-specific manifest, or explicitly scope the feature as a manifest adapter rather than a native OKF consumer.
2. Distinguish reserved files and concepts; test invalid YAML, missing `type`, and unknown extension keys and types.
3. Verify source-relative, root-relative, parent and percent-encoded paths using duplicate basenames. Missing or mismatched paths must not silently fall back. Verify reference links and ignore code spans.
4. Test relevant metadata rules for the pinned version. If writing is in scope, use a separate producer test and demonstrate round-trip preservation.
5. Run a separate, authorized private-vault integration check. A skipped vendor fixture does not count as private-vault or OKF evidence.
