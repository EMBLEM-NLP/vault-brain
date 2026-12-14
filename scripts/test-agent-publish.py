"""Exercise real isolated bare git pushes and simulated GitHub CLI failures."""
import json
import os
from pathlib import Path
import tempfile
from unittest.mock import patch
import agent_publish as a


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    os.chdir(root)
    bare = str(root / 'origin')
    a.git('init', '-q', '--bare', bare)
    a.git('init', '-q', 'work')
    os.chdir('work')
    a.git('config', 'user.name', 'Test')
    a.git('config', 'user.email', 'fixture@example.org')
    a.git('remote', 'add', 'origin', bare)
    Path('scripts').mkdir()
    for kind in ('pr', 'commit'):
        Path(f'scripts/{kind}-trailers.sh').write_text('exit 0\n')
    a.git('commit', '-q', '--allow-empty', '-m', 'base')
    base = a.git('rev-parse', 'HEAD')
    Path('change').write_text('approved')
    a.git('add', 'change')
    tree = a.git('write-tree')
    Path('change').write_text('unreviewed')
    url = 'https://github.com/EMBLEM-NLP/vault-brain/pull/99'
    prs, items, writes = [], [], []
    real = a.run

    def fake(*args):
        if args[:3] == ('git', 'remote', 'get-url'):
            return a.URL
        if args[0] != 'gh':
            return real(*args)
        op = args[2]
        val = lambda flag: args[args.index(flag) + 1]
        if op == 'list':
            return json.dumps(prs)
        if args[1:3] == ('pr', 'view'):
            return json.dumps(prs[0])
        if op == 'create':
            assert '--draft' in args and val('--base') == a.BASE
            ref = 'refs/heads/' + val('--head')
            sha = a.git('ls-remote', bare, ref).split()[0]
            assert a.git('show', sha + ':change') == 'approved'
            prs.append(dict(headRefName=val('--head'), headRefOid=sha, state='OPEN', isDraft=True, url=url,
                            isCrossRepository=False, baseRefName=a.BASE, body=val('--body')))
            if lost:
                raise TimeoutError('response lost after creation')
            return url
        if op == 'view':
            return '{"id":"project"}'
        if op == 'field-list':
            return '{"fields":[{"name":"Status","id":"field","options":[{"name":"In Progress","id":"progress"}]}]}'
        if op == 'item-list':
            return json.dumps(dict(items=[dict(content=None)] + items, totalCount=1 + len(items)))
        if op == 'item-add':
            items.append(dict(content=dict(url=val('--url')), id=str(len(items))))
            return json.dumps(items[-1])
        assert op == 'item-edit' and val('--single-select-option-id') == 'progress'
        writes.append(val('--id'))
        if len(writes) == 2:
            raise TimeoutError('retry status write')
        items[int(val('--id'))]['status'] = 'In Progress'
        return ''

    def denied():
        raise RuntimeError('lost lease')

    def fails(fn, exc):
        try:
            fn()
        except exc:
            return
        raise AssertionError('expected failure')

    with patch.object(a, 'URL', bare), patch.object(a, 'run', fake), patch.object(
            a, 'validate', lambda n, value: value):
        publish = lambda: a.publish(14, 'Demo', base, tree, lambda: None)
        fails(lambda: a.publish(14, 'Demo', base, tree, denied), RuntimeError)
        assert not a.git('ls-remote', bare)
        lost = True
        fails(publish, TimeoutError)
        assert publish() == url and len(prs) == 1
        for key, value in dict(state='CLOSED', isCrossRepository=True, baseRefName='other',
                               headRefName='other', headRefOid=base, isDraft=False, body='Refs #14').items():
            with patch.dict(prs[0], {key: value}):
                fails(lambda: a.verify_draft(14, url, base, tree), RuntimeError)
        prs.clear()
        lost = False
        with patch.object(a, 'verify_draft', wraps=a.verify_draft) as verified:
            assert publish() == url
            verified.assert_called_once_with(14, url, base, tree)
        a.git('push', '--force', bare, base + ':refs/heads/codex/worker-14-' + tree[:12])
        fails(publish, RuntimeError)
    with patch.object(a, 'run', fake):
        fails(lambda: a.sync(14, 'https://wrong.example/pull/10'), ValueError)
        fails(lambda: a.sync(14, url), TimeoutError)
        a.sync(14, url)
        a.sync(14, url)
        assert writes == ['0', '1', '1'] and len(items) == 2
    os.chdir(root.parent)
print('PASS: stale ownership, exact tree, draft retry, conflicting refs, project recovery')
