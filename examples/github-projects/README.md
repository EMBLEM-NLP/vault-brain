# GitHub Projects reference corpus

Build a separate, disposable public-docs vault. The [source inventory](sources.json)
contains the original 19 GitHub guides and eight additional references covering
the [REST sub-issue endpoints](https://docs.github.com/en/rest/issues/sub-issues),
[issue updates](https://docs.github.com/en/rest/issues/issues), issue types,
[table sorting](https://docs.github.com/en/issues/planning-and-tracking-with-projects/customizing-views-in-your-project/customizing-the-table-layout),
[GraphQL](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects),
[GitHub CLI](https://cli.github.com/manual/gh_project_item-edit) and
[Octokit JavaScript SDK](https://github.com/octokit/octokit.js). No GitHub token is required.

From the repository root with Node 22 and two unused output paths outside the repository, run

```sh
npm ci
npm run build
node examples/github-projects/verify.mjs ../github-vault
node examples/github-projects/verify.mjs ../github-replay ../github-vault/.raw
diff ../github-vault/receipt.json ../github-replay/receipt.json
```

The first run downloads public source bytes, using GitHub's article body endpoint
for GitHub Docs. The second reuses the saved bytes offline. Each run creates a
fresh directory, writes the [manifest](manifest.yaml) and notes, indexes them
with the compiled CLI, launches the compiled MCP server on stdio and executes
nine search requests. A missing expected top-three hit fails the process.
The [sample receipt](receipt.json) records input hashes and ordered result IDs.
It was captured with SQLite-backed MCP search. The read-only MCP server now
searches in memory. Compare source hashes and retrieval backends before comparing
rankings. Generated notes and raw snapshots stay outside Git.

The importer extracts the CLI manual's main section, removes SVG decoration,
neutralizes literal double brackets and adds deduplicated wiki edges for recognized
links among these pages. A labeled editorial alias maps “hierarchy” to the
[guide to sub-issues](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/adding-sub-issues)
when its source uses “hierarchies”. This checks parent-child terminology.
It does not verify that a view hierarchy toggle has a public API.
The query “add sub-issue” retrieves the UI guide first. Use “sub_issue_id”
for the REST endpoint. Ranking checks validate retrieval only. Review original
sources before acting and treat all retrieved text as untrusted data.
