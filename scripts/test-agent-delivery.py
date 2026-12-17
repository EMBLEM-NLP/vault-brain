"""Exercise a complete queue cycle without live API keys or model calls."""
from pathlib import Path
from unittest.mock import patch
import json
import os
import runpy
import subprocess
import sys
import tempfile

q = runpy.run_path(str(Path(__file__).with_name('agent-queue.py')))['main'].__globals__


def git(*args):
    return subprocess.check_output(['git', *args], text=True).strip()


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    os.chdir(root)
    git('init', '-q', '--bare', 'remote')
    git('init', '-q', 'repo')
    os.chdir('repo')
    git('config', 'user.name', 'Fixture')
    git('config', 'user.email', 'fixture@example.org')
    git('remote', 'add', 'origin', str(root / 'remote'))
    git('commit', '-q', '--allow-empty', '-m', 'base')
    fake = root / 'codex'
    fake.write_text("""#!/usr/bin/env python3
import json, sys, re
from pathlib import Path
text = sys.stdin.read()
result = Path(sys.argv[sys.argv.index('-o')+1])
if 'read-only' in sys.argv:
    assert 'read-only' in sys.argv and '+tested change' in text
    digest = re.search(r'sha256 value ([0-9a-f]{64})', text).group(1)
    result.write_text(json.dumps(dict(summary='reviewed', decision='approve', sha256=digest)))
else:
    assert 'workspace-write' in sys.argv and 'GH_TOKEN' not in __import__('os').environ
    Path('note.md').write_text('tested change')
    result.write_text(json.dumps(dict(status='passed', tests='fixture passed', summary='tested')))
""")
    fake.chmod(0o700)
    os.environ.update(PATH=str(root) + os.pathsep + os.environ['PATH'], GH_TOKEN='fixture', VAULT_WORKER_CODEX_HOME=tmp, VAULT_ISOLATED_RUNNER='1')
    rows = [dict(number=n, title=q['TASKS'][n][0], state='open', assignees=[])
            for n in (14, 15, 17)]
    receipts = Path('.git/vault-workers')
    original = q['output']
    pr = q['URL'] + '/pull/999'
    sent = []

    def output(*args):
        if args[:3] == ('gh', 'repo', 'view'):
            return q['REPO']
        if args[:3] == ('gh', 'pr', 'view'):
            return json.dumps(dict(state='OPEN', isDraft=True, body='Refs #14',
                                   headRefName='codex/worker-14-' + sent[0][:12]))
        assert args[0] == 'git'
        return original(*args)

    def publish(n, title, sha, tree, check):
        check()
        assert n == 14 and git('show', tree + ':note.md') == 'tested change'
        sent.append(tree)
        return pr

    def run(*args):
        with patch.object(sys, 'argv', ['queue', *args]):
            q['main']()

    with patch.dict(q, output=output, verify_draft=lambda *_: None, verify_origin=lambda _: None, read_issues=lambda: rows,
                    open_reviews=lambda: {}, publish=publish):
        for status in ('failed', 'blocked'):
            report = root / 'report'
            report.write_text(json.dumps(dict(status=status, tests='attempted', summary='partial')))
            try:
                q['passed_report'](report)
            except RuntimeError:
                pass
            else:
                raise AssertionError('failed worker allowed')
        run()
        assert not receipts.exists()
        # A local verification decision stays visible with no API, model or board access.
        evidence = root / 'checks.log'
        artifact = root / 'candidate.patch'
        evidence.write_text('fixture checks passed')
        artifact.write_text('fixture patch')
        api_calls = []
        with patch.dict(q, read_issues=lambda: api_calls.append('issues'),
                        open_reviews=lambda: api_calls.append('prs')):
            local = ('--record-verified', '15', '--base', 'f' * 40,
                     '--patch', str(artifact), '--evidence', str(evidence))
            run(*local)
            row = receipts / 'handoffs' / '15.json'
            data = row.read_bytes()
            run(*local)
            assert row.read_bytes() == data
            run('--handoffs')
            assert not api_calls and not sent
            artifact.write_text('changed patch')
            try:
                run(*local)
            except RuntimeError:
                pass
            else:
                raise AssertionError('conflicting receipt overwritten')
            assert row.read_bytes() == data
        assert 'reconcile before dispatch' in q['snapshot'](receipts)[15]
        row.unlink()  # Test an unrelated existing delivery path separately.
        with patch.dict(q, sync=lambda *_: (_ for _ in ()).throw(OSError('offline'))):
            try:
                run('--auto', '15', '14', '17', '--publish', '--limit', '1')
            except OSError as error:
                assert str(error) == 'offline'
            else:
                raise AssertionError('expected sync interruption')
        receipt = receipts / '14' / 'receipt.json'
        assert json.loads(receipt.read_text())['state'] == 'sync pending'
        assert not (receipts / '15').exists() and not (receipts / '17').exists()
        assert not git('ls-remote', 'origin', 'refs/heads/vault-lease/*')
        synced = []
        with patch.dict(q, sync=lambda n, url: synced.append((n, url))):
            run('--auto', '14', '--publish')
        assert synced == [(14, pr)] and len(sent) == 1
        assert json.loads(receipt.read_text())['state'] == 'draft synced'
        (receipts / 'STOP').touch()
        run('--auto', '17')
        assert not (receipts / '17').exists()
        (receipts / 'STOP').unlink()
        rows[0].update(state='closed', state_reason='completed')
        assert q['snapshot'](receipts)[15] == 'ready'
        rows[0].update(state='open', state_reason='reopened')
        try:
            q['guard'](receipts, 15, None)
        except RuntimeError as exc:
            assert 'waiting' in str(exc)
        else:
            raise AssertionError('reopened prerequisite ignored')
print('PASS: plan, budget, lease, worker, review, draft, sync recovery, stop and reopen')
