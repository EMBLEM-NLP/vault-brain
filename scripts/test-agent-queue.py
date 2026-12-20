"""Offline integration test with temporary git repository and simulated CLIs."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

base = Path(__file__).resolve().parent
queue = base / 'agent-queue.py'
tasks = json.loads((base / 'agent-tasks.json').read_text())
rows = [dict(number=int(k), title=v[0], state='open', assignees=[]) for k, v in tasks.items()]
assert len(rows) == 15
with tempfile.TemporaryDirectory() as temp:
    root = Path(temp).resolve()
    env = dict(os.environ, PATH=str(root) + os.pathsep + os.environ['PATH'])
    def run(*cmd, success=True):
        r = subprocess.run(cmd, cwd=root, env=env, text=True, capture_output=True)
        assert (r.returncode == 0) == success, (r.stdout, r.stderr)
        return r.stdout

    def stub(name, body):
        path = root / name
        path.write_text('#!/bin/sh\n' + body)
        path.chmod(0o700)

    run('git', 'init')
    run('git', '-c', 'user.email=test@example.org', '-c', 'user.name=Test',
        'commit', '--allow-empty', '-m', 'fixture')
    stub('gh', 'if [ "$1" = repo ]; then echo EMBLEM-NLP/vault-brain; elif echo "$*" | grep -q /pulls; then cat reviews.json; else cat issues.json; fi')
    stub('codex', 'cat > prompt.txt; echo checked > "$6"')
    data = root / 'issues.json'
    data.write_text('\n'.join(map(json.dumps, rows)))
    cmd = [sys.executable, str(queue)]
    reviews = root / 'reviews.json'
    reviews.write_text(json.dumps(dict(number=29, body='Refs #28 under #25. Scope for #8. External org/repo#14.')))
    plan = run(*cmd)
    assert '#8 check mention in PR #29' in plan
    assert '#28 in review PR #29' in plan
    run(*cmd, '--run', '28', success=False)
    assert '#15 waiting for [14]' in plan and '#13 ' not in plan
    run(*cmd, '--run', '15', success=False)
    run(*cmd, '--run', '14', '14', success=False)
    state = root / '.git/vault-workers'
    assert not state.exists()
    run(*cmd, '--run', '14', '17', '--jobs', '2')
    for n in ('14', '17'):
        assert ('#' + n + '.') in (state / n / 'work/prompt.txt').read_text()
        assert json.loads((state / n / 'receipt.json').read_text())['state'] == 'needs review'
    run(*cmd, '--run', '14', success=False)
    source = next(r for r in rows if r['number'] == 14)
    source.update(state='closed', state_reason='not_planned')
    data.write_text('\n'.join(map(json.dumps, rows)))
    assert '#15 waiting' in run(*cmd)
    source.update(state_reason='completed')
    data.write_text('\n'.join(map(json.dumps, rows)))
    assert '#15 ready' in run(*cmd)
    stub('codex', 'exit 1')
    run(*cmd, '--run', '15', success=False)
    assert json.loads((state / '15/receipt.json').read_text())['state'] == 'failed'
    print('PASS: plan, exclusions, dependencies, duplicate claims, parallel worktrees, reports, failure')
