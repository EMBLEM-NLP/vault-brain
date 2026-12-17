# Local HTML manual snapshots

Import only authorized, previously saved UTF-8 HTML files. The importer is
offline and uses Python's standard library for HTML conversion plus the local
Vault Brain Node.js parser for fragment mapping; it never loads source scripts or follows links. Choose a new output directory for each refresh:

~~~sh
npm ci
python3 scripts/import-html.py input-html/ snapshot-1 \
  --base https://example.org/manual/ --version 1
python3 scripts/import-html.py refreshed-html/ snapshot-2 \
  --base https://example.org/manual/ --version 2
python3 scripts/test-import-html.py
npm run index -- snapshot-2
~~~

`--base` is the original URL prefix corresponding to the saved input
directory. Same source URL yields the same note ID across refreshes. Editing
a source updates the note and hashes; a source removed upstream is absent
from the next snapshot. Use separate folders for raw input and snapshots.

The selection order is a unique `article` inside the unique `main` (or in the
document if there is no `main`), the unambiguous `main`, then the `body` or
document with a warning for legacy HTML fragments. Multiple candidate landmarks
and empty extractions fail the batch without publishing a partial snapshot.
Navigation, controls, scripts, styles, footers, and explicitly hidden content
are ignored. This is a static importer, not a browser DOM, CSS engine, or HTML5
validation engine. The safe subset includes headings, ordered and nested lists,
language-marked preformatted code, warnings, safe HTTP(S) reference URLs, and
rectangular tables with one header row and inline-only cells. Reversed or
discontinuous numbering and unsupported tables keep a source link and emit a
review warning. A merged table is not flattened into guessed row relationships.
Known deep links map only to unique HTML IDs on retrievable headings. The same
runtime parser assigns the Markdown anchors including duplicate-heading suffixes;
Python does not reimplement those rules. The original deep link remains stable
when a heading label changes but its HTML ID is unchanged. An unsupported or
ambiguous/missing fragment keeps a readable page-level link when the page is
available. Missing pages are not fabricated. In heading labels, internal links
stay page-level so target resolution cannot change the heading's own identity.

The private .brain/import-fragments.json receipt records original reference URLs,
their target status, and verified original IDs alongside runtime section IDs.
Both MCP search_sections and section get_note expose an optional sourceUrl for
a verified snapshot mapping. The reader requires matching hashes for the current
note and the stored mappings, and validates the URL and exact heading. Edited
notes, altered mappings, or missing receipts suppress citation URLs without
breaking normal retrieval. These hashes detect stale or altered snapshot files;
they are not signatures or proof the source HTML was authentic.

Each snapshot contains `.brain/import-provenance.json`, linking the original
URL/version, retained original bytes under `.brain/source-html/`, raw and
generated Markdown SHA-256, importer version/settings, extraction choice and
warnings. The engine's separate indexed-document inventory is tracked in
[#44](https://github.com/EMBLEM-NLP/vault-brain/issues/44). Import provenance
does not assert that the files were indexed. For reproducibility, compare full
snapshots made from identical input bytes, base URL and version. The synthetic
CI fixtures compare both raw and Markdown hashes. Don't publish retained raw
bytes or HTML-derived notes from private documentation without authorization.
The snapshot's `.gitignore` excludes retained raw HTML and the import receipt
from ordinary Git staging, including when the snapshot is nested in a larger
repository. This is an accidental-publish guard, not access control: it does
not untrack already tracked files, restrict filesystem access, or block
force-add. On POSIX, both the snapshot root and retained-input directory
start with owner-only mode. This does not replace access-controlled storage
or licensing review. Generated notes and the vault manifest still need
sharing review.

## Converter comparison

Tested offline on the original synthetic two-page fixture using lxml 6.1.1
and Pandoc 3.1.11.1. An explicit lxml XPath selected the article/main and
removed control elements before invoking
`pandoc --from=html --to=gfm --wrap=none` on the selected HTML via stdin.
The alternative preserved flags, nested ordered starts, command bytes and
language. It silently flattened a rowspan into a blank repeated cell and
preserved untrusted link schemes without an additional filtering step. We use
the standard-library backend for these fixtures: it needs no additional HTML conversion dependency,
keeps deterministic failure/warning behavior, and does not guess table or
link semantics. Some vendor HTML may require a reviewed site-specific
extractor; keep the source snapshot separate from the generated vault.
