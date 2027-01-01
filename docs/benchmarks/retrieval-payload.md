# Retrieval payload benchmark

The 2027-01-01 run measured the UTF-8 size of text returned by Vault Brain's
read-only MCP server on local stdio. It used Node.js 22.24.0 and MCP SDK 1.29.0.
The pinned engine revision is `85bec4479a35a8e6d32ccb28e8f1d1505f09bdfb`.
[Engine and dependency lock](https://github.com/EMBLEM-NLP/vault-brain/blob/85bec4479a35a8e6d32ccb28e8f1d1505f09bdfb/package-lock.json)

The bundled synthetic transcript-review fixture has two indexed Markdown notes,
four heading sections and two indexed graph links. Its index and log files are
bundle metadata. Four positive queries target the four headings, including two
headings with the same title and distinct anchors. A separate no-match query
returned an empty result on both paths. [Pinned fixture and input hashes](https://github.com/EMBLEM-NLP/vault-brain/tree/85bec4479a35a8e6d32ccb28e8f1d1505f09bdfb/examples/tldw-okf)

## Method

- **Note-first** calls `search_with_context` with `k=1`, then calls `get_note`
  on that hit's note ID. The returned text includes graph context and the whole note.
- **Section-first** calls `search_sections` with `k=1`, then calls `get_note`
  on that hit's section ID. The runner checks the note path, heading ID, heading
  text and exact passage against the pinned Markdown source.
- The measurement sums the UTF-8 bytes of each returned SDK text block, including
  the server's JSON whitespace. The totals include eight calls per path across
  the four positive queries. Session metadata, outer MCP framing and the separate
  no-match control sit outside the totals.

| Query | Expected section ID | Note-first bytes | Section-first bytes |
| --- | --- | ---: | ---: |
| amber checksum | `guides/TL%3BDW#verify-the-amber-checksum` | 2,782 | 1,015 |
| caption review result | `guides/TL%3BDW#review-result` | 2,782 | 723 |
| asset review result | `guides/TL%3BDW#review-result-2` | 2,782 | 842 |
| inspect the handoff | `reference/Output%20Checklist#inspect-the-handoff` | 1,685 | 984 |
| **Total** | | **10,031** | **3,564** |

The note-first path retrieved all 4 expected notes and passages. The section-first
path retrieved all 4 exact headings and passages. On this fixture, section-first
returned 6,467 fewer bytes (64.47%). The receipt retains all
16 measured tool responses and both negative-control responses with their hashes.
[Measured data](retrieval-payload.json)

These are fixed queries on a two-note synthetic fixture. Graph context can be
useful for different tasks. Each response size depends on the selected content
and response shape. Token counts, model answer quality, latency and hosted
client behavior require separate measurements.

The existing GitHub Projects files-only comparison uses a different corpus and
ranking baseline. The local Code Mode draft checks Worker Loader parity.
[Files-only comparison](https://github.com/EMBLEM-NLP/vault-brain/pull/62) ·
[Local Code Mode comparison](https://github.com/EMBLEM-NLP/vault-brain/pull/72)

## Reproduce

Run from the repository root with Node.js 22.24.0. The benchmark checks its
engine and fixture bytes against the pinned source. It copies only the hashed
fixture files into a disposable output directory.

```sh
npm ci
npm run build
scratch=$(mktemp -d)
node scripts/benchmark-retrieval-payload.mjs "$scratch/run"
python3 -I -B scripts/render-retrieval-benchmark.py --check
python3 -I -B scripts/render-retrieval-benchmark.py \
  --receipt "$scratch/run/retrieval-payload.json" --output-dir "$scratch/run"
```

The runner captures the separate CLI and MCP execution audit and requires its
verifier to pass for index, query, MCP, golden evaluation and OKF checks. The
public receipt records the run ID, required operations and bundle checksum.
The full bundle stays in the run directory because it contains local paths.
Its verifier checks integrity and receipt linkage. The benchmark itself checks
the cited body against the source and records byte counts from the SDK calls.
[Execution evidence contract](../execution-evidence.md)

Compare the `results`, `negative`, `corpus` and `totals` fields for a repeat run
on the same source, corpus and runtime. A fresh run records its observation date
and its own audit ID. The renderer recomputes the totals from recorded response text and
generates both SVGs deterministically.
