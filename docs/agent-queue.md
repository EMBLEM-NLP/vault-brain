# Local engineering queue

Run from a trusted, current checkout of EMBLEM-NLP/vault-brain on a POSIX machine with Python 3.10+, Git, authenticated GitHub CLI and authenticated Codex CLI. Use a dedicated low-privilege worker account and a clean Codex configuration without remote MCP servers, hooks or private content. Model calls can incur costs. The worker sandbox limits shell writes but does not isolate account credentials or configured integrations.

```sh
python3 scripts/test-agent-queue.py
python3 scripts/agent-queue.py
# Example only after reviewing both scopes and checking for active PRs
python3 scripts/agent-queue.py --run 14 17 --jobs 2
```

The default plan reads issue metadata and scans open PR descriptions for references. The reviewed JSON maps each engineering leaf number to [title, prerequisite numbers, task brief]. Parent issues, PRs and business work are excluded. New tasks and changed scopes require manual review of this file. The runner checks current titles, state and assignees. It does not read issue comments, execute issue bodies, enforce board status or discover new dependencies. A prerequisite must close as completed. Check the base revision and outstanding reviews before dispatch. Use a dedicated line such as `Refs #28` in draft PRs. The guard recognizes Refs, Ref, Fixes, Closes and Resolves followed by a local issue number at the start of a line. Other local issue mentions in PR bodies block dispatch for manual review, even when they only provide context. Check sidebar-only links separately.

Each explicit run uses up to three independent Codex processes (default one) and detached Git worktrees at local HEAD. The coordinator reserves each issue via an exclusive local directory shared across this clone's worktrees. Separate clones do not share reservations. Use one coordinator per repository. The shell environment excludes GitHub token variables, but local credential stores and files can still be accessible.

## Review and retry

Look under the printed vault-workers directory for each issue's receipt.json, report.md, run.log and work directory. A successful exit means review is pending. Check tracked and untracked changes, run applicable tests, and verify claims before preparing a PR. A blocked report, timeout, incomplete evidence or failure needs operator attention. No automatic branch publication, issue closure or board updates.

After preserving wanted changes and evidence, use git worktree remove on the clean work directory and move the numbered reservation folder to an archive outside vault-workers to allow a retry. Check for a running process first. Keep logs private. Run the plan again after each reviewed batch.

## Eligibility events

Once merged and enabled, the Engineering queue workflow recalculates eligibility on issue edits, assignment changes, closure, reopening, deletion or transfer and on PR changes. Manual dispatch also refreshes the report. The report uses default-branch code and read-only permissions. It never invokes workers. Local reservations are invisible to Actions. An event report is a snapshot, not a lock.

Run `python3 scripts/test-agent-rest.py` to exercise the installed gh CLI against two loopback pages without credentials. The queue uses REST state_reason because gh 2.46.0 does not expose stateReason in issue list JSON. A missing, reopened, duplicate or not_planned prerequisite keeps dependents waiting. Invalid metadata or an API error stops dispatch. The runner checks again just before starting the batch. Changes after dispatch do not cancel active workers.
