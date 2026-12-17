# Vault Brain engineering queue

The default command prints an eligibility report. It reads GitHub and starts no model. Once merged, the Engineering queue workflow also refreshes the report on issue and PR events, on manual dispatch and hourly at minute 17 UTC. Only the default branch supplies code for the report. Worker dispatch lives on an explicitly enabled host.

## Operating modes

Run from the repository root on a trusted POSIX host with Python 3.10+, Git, authenticated GitHub CLI and an authenticated Codex CLI supporting ephemeral sessions, output schemas and ignoring user config.

```sh
python3 scripts/agent-queue.py
# Supervised work in this clone, with no remote reservation or publication
python3 scripts/agent-queue.py --run 5 --jobs 1
```

The reviewed list in scripts/agent-tasks.json contains 21 leaves. Each entry holds a pinned title, prerequisites and a brief. Parent issues and commercial drafts are excluded. Add new tasks by review. Issue bodies and comments do not become prompts. Review changed scope manually. The gh 2.46.0 issue-list command lacks stateReason, so the queue uses paginated REST state_reason. Only closed and completed prerequisites count. Missing or changed titles, assignments and informal references in open PR descriptions hold work. Use a dedicated line like `Refs #28`. Sidebar links alone and project status do not establish eligibility.

## Automatic mode

Use an isolated runner with a clean checkout of the current vault-brain-p0 tip. Use a dedicated Codex profile with no remote tools, hooks or customer data. Keep coordinator GitHub credentials outside worker reach via host isolation. Use ephemeral, scoped coordinator authentication. Do not store tokens in Git URLs, Git config or visible files. A fresh HOME and an environment allowlist reduce accidental inheritance but do not isolate files, processes or Git configuration. VAULT_ISOLATED_RUNNER is an operator assertion, not sandbox enforcement. Do not enable on a shared developer workstation with accessible secrets.

Automatic mode needs matching GitHub origin fetch and push URLs, synchronized clocks, permission to create, replace and delete only the dedicated vault-lease/* marker branches, and an absolute VAULT_WORKER_CODEX_HOME for the model profile. Draft publication additionally requires Git identity, branch creation, PR write access and GitHub Projects write access for EMBLEM-NLP #8. Check branch rules in a staging repository before rollout. Keep credentials out of the logs.

```sh
# Example after the above checks. The runner must already provide the profile path.
export VAULT_ISOLATED_RUNNER=1
python3 scripts/agent-queue.py --auto 5 7 26 --cycles 4 --interval 900 --jobs 2 --limit 3
```

This example performs up to four checks, 900 seconds apart after each cycle, with at most two simultaneous workers and three tasks total. Each cycle rereads GitHub so missed events are recovered. No eligible issue means no model call. Each task gets a ten-minute remote lease, detached worktree and independent read-only review. Workers have a 30-minute total deadline and at most two attempts. Only exit 75 on an unchanged clean tree retries. Review gets one ten-minute attempt. These are time and task limits, not a currency ceiling. Model usage may incur charges.

Add `--publish` only for a reviewed allowlist authorized for automatic draft publication. A worker must report passed checks and an independent reviewer must approve the exact diff. Worker test claims are self-reported. GitHub CI and human review remain necessary. Publication creates a new content-addressed branch and a draft PR, then moves the issue and draft into In Progress on Project #8 while preserving Done. No automatic merge, issue closure, release, or billing change occurs. Publication is public. Use only public fixtures. File and secret checks are heuristic.

## Local verification handoff

When a manually verified patch has no GitHub draft, record that checkpoint before handing it off:

```sh
python3 scripts/agent-queue.py --record-verified 58 --base <full-base-sha> --patch <patch-file> --evidence <test-log>
python3 scripts/agent-queue.py --handoffs
```

This locally attests that an operator verified the work. It stores hashes, not the files or their contents, under the clone's common Git directory. An exact repeat is harmless; conflicting input needs operator review. The report makes the next decision explicit: publish an approved draft or keep local. A manual receipt prevents a duplicate dispatch if the issue is also in the reviewed queue. After resolving the handoff, archive its receipt outside the active handoff directory. A local receipt is not visible to GitHub, Projects, other clones or Actions, and does not authorize publication.

For autonomous runs, an independently reviewed tree with no publication prints the same checkpoint. A failed or interrupted publication attempt is shown as outcome unverified, not as unpublished. Check the remote branch and draft before any retry. Only the existing scoped publication path can transition the board; never infer Done from local tests.

## Stop and recover

Place a file named STOP inside the printed vault-workers directory under the common Git directory. SIGINT or SIGTERM also requests shutdown. Stop, eligibility, open reviews and ownership are checked during work at approximately 60-second intervals and before publication. State changes are not atomic with GitHub writes. An in-flight operation may finish. API failures stop the batch. Use a single scheduler per clone. Manual mode has local reservations only and must not overlap automatic mode for the same issues.

Inspect receipt.json, report.md or report.json, run.log, review.json, review.diff, review.log and the work directory for each task. Preserve evidence privately. Restarting automatic publication for the same selection retries a pending project sync after verifying the draft and remote tree. If a response was lost before recording the URL, check the corresponding branch and open PR before any retry. For a stale reservation, first confirm no worker is active, preserve changes and remove only clean finished worktrees with git worktree remove. Archive the numbered folder outside vault-workers. Expired remote markers are reclaimed using compare-and-swap. Invalid markers require operator review. Refresh the trusted checkout after default branch changes.

## Offline acceptance

```sh
for test in scripts/test-agent-*.py; do python3 "$test" || exit 1; done
```

Tests use loopback REST responses, disposable remotes, synthetic changes and simulated model and GitHub responses. They cover contention, stale releases, cancellation, blocked and modified reviews, draft recovery and interrupted board updates. They do not establish live authentication, Windows process handling, branch permissions or production isolation.
