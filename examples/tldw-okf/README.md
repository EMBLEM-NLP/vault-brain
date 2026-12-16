# Synthetic TL;DW.md fixture

This downstream fixture models a short tutorial about reviewing a transcript export. Its transcript, review plan, cue IDs, diagrams, and Markdown are original synthetic data. The portable knowledge bundle is under `bundle/`.

`fixture.json` pins the OKF revision, file hashes, and expected consumer results. Run `npm run check:tldw-fixture` for the producer-side validation and `npm run check:okf` to verify indexing, links, and heading citations through the Vault Brain CLI and MCP. The release workflow runs the consumer checks against an installed tarball.
