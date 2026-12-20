# Public GitHub Projects retrieval comparison

From a clean checkout, build and capture the public corpus as described in
[README.md](README.md). Use a disposable output directory, never a private
vault. Then compare retrieval on the same captured Markdown:

```sh
node examples/github-projects/compare-retrieval.mjs ../github-vault > ../github-comparison.json
node examples/github-projects/compare-retrieval.mjs ../github-replay > ../github-replay-comparison.json
```

The second comparison makes no network calls. Compare source and Markdown hashes,
manifest hash, revision, and outcomes across receipts. Run IDs and times are
intentionally different; a nonempty historical source-drift list means the old
SQLite receipt is not a same-input reference. Run the build from the recorded
checkout: the entry-point hash is not an assertion about every compiled module.

The files-only control is a deterministic heading/token-overlap scan, inspired by
[RinDig's ICM](https://github.com/RinDig/Interpretable-Context-Methodology), not a
test of its full agent workflow. Vault Brain uses read-only MCP stdio in-memory
section search and resolves each returned heading ID. Both receive the same
queries and top-three budget. The multi-document case checks evidence from
two separate lookups, not multi-hop graph reasoning. The unanswerable canary
tests empty retrieval, not model abstention. A hit counts only when a section
from the expected note contains its expected evidence literal. Heading IDs are
validated by round trip, not compared with annotated gold heading IDs. The note
count is scan scope, not model context tokens or latency.

[GlitchCatClub's graph-memory-starter](https://github.com/Glitch-Cat-Club/graph-memory-starter)
is deliberately not executed here. Compare it separately only after defining
and reviewing a shared, pinned typed-graph fixture; do not install its hooks or
give it private notes for this audit. Assistant answer accuracy, source
synthesis and difficult negative cases require a separately scored run.

The additional action-aware cases require the exact section and its ancestors
for the specific query. They report the first correct rank and earlier
same-document literal hits in other sections. For example, a Remove parameter
does not satisfy an Add query, and a command's lead text does not satisfy its
Options citation. The legacy four-case score is intentionally retained for
continuity; a bare identifier may legitimately appear under multiple actions.
