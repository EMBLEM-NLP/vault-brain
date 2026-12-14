# OKF consumer acceptance gate

This is a **synthetic compatibility baseline**, not an OKF bundle validator, a
producer/export test, or full consumer certification. It does not add OKF support
to the engine.

The target is [Open Knowledge Format v0.3 at revision 527e81a](https://github.com/open-knowledge-format/open-knowledge-format/blob/527e81aff55992be21507e97004286789126f88c/SPEC.md).
This is the upstream v0.3 text, pinned rather than tracking its default branch.
v0.3 explicitly defines consumer conformance (section 11.2) and exact link
resolution (section 6). Earlier exploration targeted v0.1; it is not evidence
that this v0.3 baseline passes.

## Run

Use the same checkout and Node.js setup as the engine. After installing its
locked dependencies:

```sh
npm ci
npm run check:okf
# JSON receipt without npm's script banner:
npm run --silent check:okf
```

No credentials, network calls, private vault, or submodule are needed for the
check. The harness creates disposable fixtures and launches the actual local
`index`, `query`, and MCP stdio `serve` commands from outside the checkout.
It reads the public MCP `get_note` response, not internal parser functions.

| Exit | Receipt | Meaning                                                                                                                      |
| ---: | ------- | ---------------------------------------------------------------------------------------------------------------------------- |
|    0 | `pass`  | Every required check in this profile passed. This is not full OKF compliance.                                                |
|    1 | `fail`  | Engine controls passed, but at least one required OKF check failed. This is expected until the engine supports this profile. |
|    2 | `error` | The ordinary engine controls or harness setup failed, so no OKF compatibility conclusion can be drawn.                       |

The healthy-engine controls exercise real CLI indexing, retrieval and MCP
wikilink resolution. The required fixture uses only OKF files, without a
`.brain/manifest.yaml`. It checks CLI indexing and retrieval, MCP loading,
preservation of the fixture's unknown type and extension key, exclusion of
root/nested `index.md` and `log.md` and supporting Markdown from concept lookup,
and exact links through sibling, root, parent, percent-encoded and
reference-style Markdown paths. Duplicate basenames, broken links, a
wrong-case path, a path outside the bundle and link-like inline code are
negative controls.

If raw MCP loading fails, the harness also runs the fixture with a Vault Brain
manifest to expose downstream problems. These `diagnostic` checks **never**
upgrade a failing required profile to a pass. Their only purpose is to
separate the missing raw-bundle entry point from graph behavior.

This baseline does not cover all CommonMark or metadata combinations, provenance
and lifecycle semantics (including freshness and trust-tier computation), all
path fields, attested computations, write-back/round-tripping, or any real
content-vault results. The separate `npm test` suite is not changed to depend
on this intentionally failing gate.
