# Developer-alpha validation

Start with a clean engine checkout and Node 22.22.1 or newer in the Node 22 line.
Run `npm ci`, `npm run typecheck`, `npm run lint`, and `npm test`. Then follow
the README's sample indexing, query, and evaluation commands. Public CI checks
out only the engine and bundled sample. Private-vault results must be collected
separately from an authorized environment.

## Two-vault citation check

On separate disposable copies of the vaults, choose one known source and a
unique ATX heading (level 2–6) with nonempty text for each test. Index each copy,
then repeat the following for each case:

```sh
npm run index -- /absolute/path/to/vault-copy
node scripts/check-heading-citation.mjs /absolute/path/to/vault-copy \
  "query terms" "folder/note.md" "note-id" "Exact heading" "exact-heading"
```

The checker launches a local MCP session from outside the engine checkout. It
requires the expected section within the first 20 results, checks the note ID,
source path, heading, and text, and runs negative controls. It prints only a
pass receipt with rank and check flags. Record engine and vault revisions and
the pinned expectations in the private verification record; don't upload
private vault text or indexes as public artifacts. This is a targeted retrieval
check, not a score for the whole corpus or proof of its link graph.

## Gates that must pass before expanding support

- **OKF consumer support:** Run `npm run check:okf` before claiming the pinned
  profile works. The opt-in **OKF consumer acceptance** workflow can be
  dispatched manually or triggered on a pull request labeled `okf-consumer`.
  Keep ordinary sample CI independent while the compatibility gate is red.
  See [scope and exit codes](okf-consumer-gate.md).
- **Write-back expansion:** Run the [disposable write-back gate](writeback-gate.md).
  Do not broaden access while the gate is blocked. Manual file recovery does not
  prove that the server provides permission enforcement or rollback.
