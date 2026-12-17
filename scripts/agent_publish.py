"""Coordinator-only draft publishing. No credentials or issue text enter workers."""
import json
import os
import re
import subprocess

REPO = 'EMBLEM-NLP/vault-brain'
URL = 'https://github.com/' + REPO
BASE = 'vault-brain-p0'
BOARD = ('8', '--owner', 'EMBLEM-NLP', '--format', 'json')


def run(*args):
    return subprocess.check_output(args, text=True, timeout=45,
                                   env=dict(os.environ, GH_PROMPT_DISABLED='1',
                                            GIT_TERMINAL_PROMPT='0', GH_HOST='github.com')).strip()


def git(*args):
    return run('git', *args)


def validate(n, url):
    if type(n) is not int or n <= 0 or not re.fullmatch(re.escape(URL) + r'/pull/[1-9]\d*', url):
        raise ValueError('invalid issue or draft URL')
    return url


def target(n, base, tree_hash):
    if type(n) is not int or n <= 0 or not all(
            re.fullmatch('[a-f0-9]{40}', oid) for oid in (base, tree_hash)):
        raise ValueError('expected an issue number and full commit/tree IDs')
    remote = git('remote', 'get-url', '--push', '--all', 'origin')
    if remote.removesuffix('.git') not in (URL, 'git@github.com:' + REPO, 'ssh://git@github.com/' + REPO):
        raise RuntimeError('unexpected push remote')
    if git('cat-file', '-t', tree_hash) != 'tree' or git('rev-parse', base + '^{tree}') == tree_hash:
        raise RuntimeError('invalid or empty review')
    branch = f'codex/worker-{n}-{tree_hash[:12]}'
    ref = 'refs/heads/' + branch
    return remote, branch, ref


def verified_head(remote, ref, base, tree_hash):
    head = git('ls-remote', '--refs', remote, ref).split()
    if head:
        git('fetch', '--no-tags', '--no-write-fetch-head', remote, head[0])
        if git('show', '-s', '--format=%P %T', head[0]) != f'{base} {tree_hash}':
            raise RuntimeError('branch differs from approved commit')
    return head


def verify_draft(n, url, base, tree_hash):
    validate(n, url)
    remote, branch, ref = target(n, base, tree_hash)
    pr = json.loads(run('gh', 'pr', 'view', url, '-R', REPO, '--json',
                        'url,state,isDraft,isCrossRepository,headRefOid,headRefName,baseRefName,body'))
    marker = f'Reviewed tree `{tree_hash}` at base `{base}`.'
    if (pr['url'] != url or pr['state'] != 'OPEN' or pr['isDraft'] is not True
            or pr['isCrossRepository'] is not False or pr['headRefName'] != branch
            or pr['baseRefName'] != BASE
            or (pr['body'] or '').splitlines()[:3] != [f'Refs #{n}', '', marker]
            or verified_head(remote, ref, base, tree_hash) != [pr['headRefOid'], ref]):
        raise RuntimeError('conflicting pull request')
    return url


def publish(n, title, base, tree_hash, check):
    """Use the exact approved tree. Never push worker HEAD or replace a branch."""
    remote, branch, ref = target(n, base, tree_hash)
    prs = json.loads(run('gh', 'pr', 'list', '-R', REPO, '--head', branch, '--state', 'all',
                         '--json', 'url'))
    if prs:
        if len(prs) != 1:
            raise RuntimeError('conflicting pull requests')
        return verify_draft(n, prs[0]['url'], base, tree_hash)
    head = verified_head(remote, ref, base, tree_hash)
    if not head:
        trailers = run('sh', 'scripts/commit-trailers.sh')
        commit = git('commit-tree', tree_hash, '-p', base, '-m', f'{title} (#{n})\n\n{trailers}')
        check()
        git('push', '--no-follow-tags', '--force-with-lease=' + ref + ':', remote, f'{commit}:{ref}')
    else:
        commit = head[0]
    body = f'Refs #{n}\n\nReviewed tree `{tree_hash}` at base `{base}`.\n\n'
    body += run('sh', 'scripts/pr-trailers.sh')
    check()
    if git('ls-remote', '--refs', remote, ref).split() != [commit, ref]:
        raise RuntimeError('remote branch changed')
    url = run('gh', 'pr', 'create', '-R', REPO, '--draft', '--head', branch,
              '--base', BASE, '--title', title, '--body', body)
    return verify_draft(n, url, base, tree_hash)


def sync(n, pr_url):
    """Retry after publication without creating another draft. Preserve Done."""
    validate(n, pr_url)
    project = json.loads(run('gh', 'project', 'view', *BOARD))['id']
    fields = json.loads(run('gh', 'project', 'field-list', *BOARD, '--limit', '100'))['fields']
    status, = [f for f in fields if f['name'] == 'Status']
    progress, = [o['id'] for o in status['options'] if o['name'] == 'In Progress']
    items = json.loads(run('gh', 'project', 'item-list', *BOARD, '--limit', '1000'))
    if items['totalCount'] > len(items['items']):
        raise RuntimeError('incomplete project item list')
    for url in (f'{URL}/issues/{n}', pr_url):
        item = next((i for i in items['items'] if (i.get('content') or {}).get('url') == url), None)
        if item is None:
            item = json.loads(run('gh', 'project', 'item-add', *BOARD, '--url', url))
        if item.get('status') in (None, '', 'Todo'):
            run('gh', 'project', 'item-edit', '--project-id', project, '--id', item['id'],
                '--field-id', status['id'], '--single-select-option-id', progress)
