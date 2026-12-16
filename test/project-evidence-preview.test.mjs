import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('manual evidence preview validates links, exact head, statuses and safe output', () => {
  const fixture = String.raw`
import runpy
m = runpy.run_path("scripts/preview-project-evidence.py")
repo = "EMBLEM-NLP/vault-brain"
web = "https://github.com/" + repo
head = "a" * 40
issue = {"number": 20, "html_url": web + "/issues/20", "body": "SECRET ISSUE TEXT"}
pr = {"number": 63, "html_url": web + "/pull/63", "base": {"repo": {"full_name": repo}},
      "head": {"sha": head}, "draft": True, "state": "open", "merged": False,
      "body": "SECRET PR TEXT\n\nRefs #20, #21."}
run = {"head_sha": head, "name": "<img> @someone", "id": 49745343146,
       "path": ".github/workflows/ci.yml@refs/heads/vault-brain-p0", "status": "in_progress", "event": "pull_request"}
check = {"head_sha": head, "name": "build", "id": 123456789012, "status": "completed", "conclusion": "skipped"}

def reader(issue=issue, pr=pr, current=pr, runs=(run,), checks=(check,)):
    seen = []
    def read(path, **params):
        seen.append(path)
        if path == "/issues/20":
            return issue
        if path == "/pulls/63":
            return current if seen.count(path) > 1 else pr
        if path == "/actions/runs":
            assert params["head_sha"] == head
            return {"total_count": len(runs), "workflow_runs": runs}
        if path == f"/commits/{head}/check-runs":
            assert params["filter"] == "latest"
            return {"total_count": len(checks), "check_runs": checks}
        raise AssertionError(path)
    return read

def reject(read, issue_input="20", pr_input="63"):
    try:
        m["preview"](repo, issue_input, pr_input, read)
    except ValueError:
        return
    raise AssertionError("expected refusal")

out = m["preview"](repo, "20", "63", reader())
assert "**draft**" in out and head in out and "explicitly references issue #20" in out
assert "CI: in_progress" in out and "completed / skipped" in out and "missing for this exact head" in out
assert "SECRET" not in out and "<img>" not in out and "@someone" not in out
ready = {**pr, "draft": False}
assert "**ready for review**" in m["preview"](repo, 20, 63, reader(pr=ready, current=ready))
related = {**pr, "body": "Related to #20. This does not close the issue."}
assert "explicitly references issue #20" in m["preview"](repo, 20, 63, reader(pr=related, current=related))
reject(reader(pr={**pr, "body": "Related to #200. Wrong issue."}))
assert "None returned" in m["preview"](repo, 20, 63, reader(runs=(), checks=()))
reject(reader(), "20; touch x")
reject(reader(issue={**issue, "pull_request": {}}))
reject(reader(pr={**pr, "body": "Refs #200"}))
reject(reader(pr={**pr, "body": "~" * 3 + "\nRefs #20\n" + "~" * 3}))
reject(reader(pr={**pr, "body": "<!--\nRefs #20\n-->"}))
reject(reader(pr={**pr, "base": {"repo": {"full_name": "other/repo"}}}))
reject(reader(checks=({**check, "head_sha": "b" * 40},)))
reject(reader(current={**pr, "head": {"sha": "b" * 40}}))
`;
  const result = spawnSync('python3', ['-I', '-c', fixture], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});

