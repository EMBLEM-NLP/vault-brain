# Local engineering queue

Run from a trusted, current checkout of EMBLEM-NLP/vault-brain on a POSIX machine with Python 3.10+, Git, authenticated GitHub CLI and authenticated Codex CLI. Use a dedicated low-privilege worker account and a clean Codex configuration without remote MCP servers, hooks or private content. Model calls can incur costs. The worker sandbox limits shell writes but does not isolate account credentials or configured integrations.

```sh
python3 scripts/test-agent-queue.py
python3 scripts/agent-queue.py
# Example only after reviewing both scopes and checking for active PRs
python3 scripts/agent-queue.py --run 14 17 --jobs 2
```

The default plan reads issue metadata only. The reviewed JSON maps each engineering leaf number to [title, prerequisite numbers, task brief]. Parent issues, PRs and business work are excluded. New tasks and changed scopes require manual review of this file. The runner checks current titles, state and assignees. It does not read issue comments, execute issue bodies, inspect PRs, enforce board status or discover new dependencies. A prerequisite must close as completed. Check the base revision and outstanding reviews before dispatch. Skip #28 while this PR is in progress.

Each explicit run uses up to three independent Codex processes (default one) and detached Git worktrees at local HEAD. The coordinator reserves each issue via an exclusive local directory shared across this clone's worktrees. Separate clones do not share reservations. Use one coordinator per repository. The shell environment excludes GitHub token variables, but local credential stores and files can still be accessible.

## Review and retry

Look under the printed vault-workers directory for each issue's receipt.json, report.md, run.log and work directory. A successful exit means review is pending. Check tracked and untracked changes, run applicable tests, and verify claims before preparing a PR. A blocked report, timeout, incomplete evidence or failure needs operator attention. No automatic branch publication, issue closure or board updates.

After preserving wanted changes and evidence, use git worktree remove on the clean work directory and move the numbered reservation folder to an archive outside vault-workers to allow a retry. Check for a running process first. Keep logs private. Run the plan again after each reviewed batch.
