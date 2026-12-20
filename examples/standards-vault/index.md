---
type: index
title: Documentation standards vault
description: Pinned Markdown reference notes and selected retrieval fixtures.
---

# Documentation standards vault

This small bundle contains paraphrased notes and original examples, not copies of the standards:

- [CommonMark code fences](reference/commonmark.md)
- [GitHub Flavored Markdown tables](reference/gfm.md)
- [Open Knowledge Format provenance](reference/open-knowledge-format.md)

The fixture verifies preservation of fenced commands, table cells, and source metadata through the local read-only connector. It does not certify full standards conformance. No network calls are required after installing the engine dependencies, and example commands are never executed.

Run `node --import tsx --test test/standards-vault.test.ts` from the repository root.
