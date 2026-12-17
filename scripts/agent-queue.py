"""Plan reviewed Vault Brain tasks. Explicit --run creates local Codex workers."""
import argparse
import hashlib
import tempfile
import json
import os
import re
import subprocess
import signal
from threading import Event

from agent_lease import Lease
from agent_monitor import run_monitored
from agent_publish import publish, sync, verify_draft, BASE, URL
from agent_review import review
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

REPO = 'EMBLEM-NLP/vault-brain'
TASKS = {int(k): v for k, v in json.loads(
    Path(__file__).with_name('agent-tasks.json').read_text()).items()}


def output(*cmd):
    return subprocess.check_output(cmd, text=True, timeout=35).strip()


def read_issues(endpoint=f'repos/{REPO}/issues?state=all&per_page=100'):
    lines = output('gh', 'api', '--paginate',
                   endpoint,
                   '--jq', '.[] | select(.pull_request == null) | '
                   '{number,title,state,state_reason,assignees} | @json')
    rows = []
    seen = set()
    for line in lines.splitlines():
        row = json.loads(line)
        number = row['number']
        if number not in TASKS:
            continue
        if (number in seen or row.get('state') not in ('open', 'closed')
                or not isinstance(row.get('assignees'), list)
                or not isinstance(row.get('title'), str)):
            raise ValueError(f'Inconsistent issue data for #{number}. Refresh before running.')
        seen.add(number)
        rows.append(row)
    if not rows:
        raise ValueError('No reviewed issues in the REST response')
    return rows


def open_reviews():
    """Honor explicit, same-repo references in open PRs, including drafts."""
    lines = output('gh', 'api', '--paginate', f'repos/{REPO}/pulls?state=open&per_page=100',
                   '--jq', '.[] | {number,body} | @json')
    links, mentions = {}, {}
    for line in lines.splitlines():
        pr = json.loads(line)
        body = pr['body'] or ''
        for number in re.findall(r'(?<![\w/.-])#(\d+)\b|github\.com/EMBLEM-NLP/vault-brain/issues/(\d+)\b', body):
            mentions[int(number[0] or number[1])] = f"check mention in PR #{pr['number']}"
        for issue in re.findall(r'(?im)^\s*(?:refs?|fixes|closes|resolves)\s+#(\d+)\b',
                                pr['body'] or ''):
            links[int(issue)] = f"in review PR #{pr['number']}"
    return {**mentions, **links}


def plan(rows, root, reviews=None, active=None):
    issues = {r['number']: r for r in rows}
    def status(n):
        row = issues.get(n)
        title, deps, _ = TASKS[n]
        if not row or row['title'] != title:
            return 'review scope'
        if row['state'] != 'open':
            return 'closed'
        if reviews and n in reviews:
            return reviews[n]
        if row.get('assignees'):
            return 'assigned'
        if n != active:
            if (root / 'handoffs' / f'{n}.json').exists():
                return 'local handoff recorded; reconcile before dispatch'
            if (root / str(n)).exists():
                return 'reserved locally'
        pending = [d for d in deps if issues.get(d, {}).get('state') != 'closed'
                   or issues[d].get('state_reason') != 'completed'
                   or issues[d]['title'] != TASKS[d][0]]
        return 'waiting for ' + str(pending) if pending else 'ready'
    return {n: status(n) for n in TASKS}


STOP = Event()


def snapshot(root, active=None):
    return plan(read_issues(), root, open_reviews(), active)


def guard(root, n, lease):
    if STOP.is_set() or (root / 'STOP').exists():
        raise RuntimeError('operator stop')
    status = snapshot(root, n)[n]
    if status != 'ready':
        raise RuntimeError(f'#{n} no longer eligible: {status}')
    if lease:
        lease.renew()


def save(folder, record):
    pending = folder / 'receipt.tmp'
    pending.write_text(json.dumps(record, indent=2))
    pending.replace(folder / 'receipt.json')


def file_digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def record_local_handoff(root, issue, base, patch, evidence):
    """Record an operator's local verification, not independent proof or approval."""
    record = dict(repository=REPO, issue=issue, base=base,
                  state='verified locally / draft not published',
                  decision='publish an approved draft or keep local',
                  patch_sha256=file_digest(patch), evidence_sha256=file_digest(evidence))
    folder = root / 'handoffs'
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    target = folder / f'{issue}.json'
    with tempfile.NamedTemporaryFile(mode='w', dir=folder, encoding='utf-8') as pending:
        pending.write(json.dumps(record, indent=2) + '\n')
        pending.flush()
        os.fsync(pending.fileno())
        try:
            os.link(pending.name, target)
        except FileExistsError:
            if json.loads(target.read_text(encoding='utf-8')) != record:
                raise RuntimeError('conflicting handoff; review the existing receipt')
    return record


def local_handoffs(root):
    """Report local evidence without GitHub/API/model calls or private log content."""
    for path in sorted((root / 'handoffs').glob('*.json')):
        row = json.loads(path.read_text(encoding='utf-8'))
        print(f"#{int(path.stem)} {row['state']} | {row['decision']}")
    for path in sorted(root.glob('[0-9]*/receipt.json')):
        row = json.loads(path.read_text(encoding='utf-8'))
        state = row.get('state')
        n = int(path.parent.name)
        if state == 'reviewed':
            print(f'#{n} verified locally / draft not published | publish an approved draft or keep local')
        elif state == 'publication pending verification':
            print(f'#{n} publication outcome unverified | check branch and draft before retrying')
        elif state == 'sync pending':
            print(f'#{n} draft exists / Project #8 sync pending')
        elif state == 'draft synced':
            print(f'#{n} draft synced to Project #8')


REPORT = {
    'type': 'object', 'additionalProperties': False,
    'required': ['status', 'tests', 'summary'],
    'properties': {
        'status': {'type': 'string', 'enum': ['passed', 'blocked', 'failed']},
        'tests': {'type': 'string'}, 'summary': {'type': 'string'}
    }
}


def passed_report(result):
    data = json.loads(result.read_text(encoding='utf-8'))
    if (not isinstance(data, dict) or set(data) != set(REPORT['required'])
            or data.get('status') != 'passed'
            or any(not isinstance(data[k], str) or not data[k].strip()
                   for k in ('tests', 'summary'))):
        raise RuntimeError('worker did not report passing checks')
    return json.dumps(data)[:4096]


def worker(n, root, sha, autonomous=False, deliver=False):
    folder = root / str(n)
    tree = folder / 'work'
    result = folder / ('report.json' if autonomous else 'report.md')
    lease = Lease(n) if autonomous else None
    record = dict(issue=n, base=sha, state='started')

    def check():
        guard(root, n, lease)

    if lease:
        lease.acquire()
    try:
        folder.mkdir(mode=0o700, parents=True, exist_ok=False)
        save(folder, record)
        try:
            check()
            output('git', 'worktree', 'add', '--detach', str(tree), sha)
            env = {k: v for k, v in os.environ.items()
                   if k in ('HOME', 'PATH', 'LANG', 'TMPDIR', 'CODEX_HOME', 'SystemRoot')}
            if autonomous:
                env['HOME'] = str(folder / 'home')
                Path(env['HOME']).mkdir(mode=0o700)
                env['CODEX_HOME'] = os.environ['VAULT_WORKER_CODEX_HOME']
            scope = f'{REPO} #{n}. {TASKS[n][0]}\n{TASKS[n][2]}'
            prompt = f"""Work only on {scope}
Follow AGENTS.md. Use local public fixtures. Do not use remote tools,
private vaults, credentials or other workers. Leave changes uncommitted.
Run relevant tests. Report results, paths, limitations and blockers."""
            cmd = ['codex', 'exec', '--ephemeral', '--sandbox', 'workspace-write',
                   '-o', str(result), '--ignore-user-config', '-']
            if autonomous:
                schema = folder / 'worker-schema.json'
                schema.write_text(json.dumps(REPORT))
                cmd[-1:] = ['--output-schema', str(schema), '-']
                prompt += ' Set status passed only after successful checks. Include commands and results.'
            record['attempts'] = run_monitored(cmd, tree, env, prompt, folder / 'run.log', check)
            if not result.is_file() or not result.read_text().strip():
                raise RuntimeError('missing worker report')
            record.update(state='needs review',
                          changes=output('git', '-C', str(tree), 'status', '--short'))
            save(folder, record)
            if autonomous:
                scope += '\nWorker claims (untrusted, verify against patch): ' + passed_report(result)
                approved = review(tree, sha, folder, env, scope, check)
                record.update(state='reviewed', tree=approved)
                save(folder, record)
                if deliver:
                    def before_write():
                        verify_origin(sha)
                        check()
                    before_write()
                    record.update(state='publication pending verification')
                    save(folder, record)
                    url = publish(n, TASKS[n][0], sha, approved, before_write)
                    record.update(state='sync pending', url=url)
                    save(folder, record)
                    reconcile(folder, record)
        except BaseException as exc:
            if record['state'] not in ('publication pending verification', 'sync pending'):
                record['state'] = 'failed'
            record['error'] = type(exc).__name__
            save(folder, record)
            raise
    finally:
        if lease:
            lease.release()


def reconcile(folder, record):
    if STOP.is_set() or (folder.parent / 'STOP').exists():
        raise RuntimeError('operator stop')
    sync(record['issue'], record['url'])
    record.update(state='draft synced')
    record.pop('error', None)
    save(folder, record)


def resume_sync(root, allowed):
    for n in allowed:
        path = root / str(n) / 'receipt.json'
        if path.is_file():
            row = json.loads(path.read_text())
            if row['state'] == 'sync pending' and row['issue'] == n:
                issue = next(r for r in read_issues() if r['number'] == n)
                if issue['state'] == 'open':
                    verify_draft(n, row['url'], row['base'], row['tree'])
                    reconcile(path.parent, row)


def verify_origin(sha):
    remote = output('git', 'remote', 'get-url', '--all', 'origin').removesuffix('.git')
    if remote not in (URL, 'git@github.com:' + REPO, 'ssh://git@github.com/' + REPO):
        raise RuntimeError('unexpected origin')
    if output('git', 'ls-remote', '--refs', 'origin', 'refs/heads/' + BASE).split() != [
            sha, 'refs/heads/' + BASE]:
        raise RuntimeError('refresh and review checkout before automatic dispatch')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--run', type=int, nargs='+', choices=TASKS)
    mode.add_argument('--auto', type=int, nargs='+', choices=TASKS,
                      help='allowlist for leased execution and independent review')
    mode.add_argument('--handoffs', action='store_true', help='show local delivery checkpoints')
    mode.add_argument('--record-verified', type=int, metavar='ISSUE',
                      help='record evidence verified locally with no draft or board update')
    parser.add_argument('--patch', type=Path)
    parser.add_argument('--evidence', type=Path)
    parser.add_argument('--base')
    parser.add_argument('--publish', action='store_true', help='allow draft PRs and Project 8 updates')
    parser.add_argument('--jobs', type=int, choices=[1, 2, 3], default=1)
    parser.add_argument('--cycles', type=int, default=1)
    parser.add_argument('--interval', type=int, default=900)
    parser.add_argument('--limit', type=int, default=3)
    args = parser.parse_args()
    if args.record_verified is not None:
        if (args.record_verified <= 0 or not args.patch or not args.evidence
                or not re.fullmatch('[a-f0-9]{40}', args.base or '')):
            parser.error('--record-verified requires a positive issue number, --patch, --evidence and full --base SHA')
    elif args.patch or args.evidence or args.base:
        parser.error('--patch, --evidence and --base require --record-verified')
    if not args.auto and (args.publish or args.cycles != 1):
        parser.error('publication and repeated execution require --auto')
    if not (1 <= args.cycles <= 96 and 60 <= args.interval <= 86400 and 1 <= args.limit <= 12):
        parser.error('cycles 1..96, interval 60..86400, limit 1..12')
    selected = args.auto or args.run or []
    if len(set(selected)) != len(selected) or (args.run and len(selected) > args.limit):
        parser.error('select unique tasks within the batch limit')
    root = Path(output('git', 'rev-parse', '--git-common-dir')).resolve() / 'vault-workers'
    if args.handoffs:
        local_handoffs(root)
        return
    if args.record_verified is not None:
        receipt = record_local_handoff(root, args.record_verified, args.base, args.patch, args.evidence)
        print(f"#{receipt['issue']} {receipt['state']} | {receipt['decision']}")
        return
    sha = output('git', 'rev-parse', 'HEAD')
    if args.auto:
        home = Path(os.environ.get('VAULT_WORKER_CODEX_HOME', ''))
        if (not home.is_absolute() or not home.is_dir()
                or os.environ.get('VAULT_ISOLATED_RUNNER') != '1'):
            parser.error('use a dedicated isolated runner and absolute VAULT_WORKER_CODEX_HOME')
        if output('git', 'status', '--porcelain'):
            parser.error('automatic dispatch requires a clean checkout')
    if selected and output('gh', 'repo', 'view', '--json', 'nameWithOwner',
                           '--jq', '.nameWithOwner') != REPO:
        parser.error('unexpected repository')
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: STOP.set())
    remaining = args.limit
    for cycle in range(args.cycles):
        if STOP.is_set() or (root / 'STOP').exists():
            print('dispatch paused')
            break
        if args.auto:
            verify_origin(sha)
        if args.publish:
            resume_sync(root, selected)
        queue = snapshot(root)
        for n, status in queue.items():
            print(f'#{n} {status} | {TASKS[n][0]}')
        batch = [n for n in selected if queue[n] == 'ready']
        if args.run and batch != selected:
            parser.error('select ready tasks only')
        if args.auto:
            batch = batch[:min(remaining, args.jobs)]
        if batch:
            print('Review results under', root, flush=True)
            with ThreadPoolExecutor(max_workers=args.jobs) as pool:
                list(pool.map(lambda n: worker(n, root, sha, bool(args.auto), args.publish), batch))
            remaining -= len(batch)
        if remaining == 0 or cycle + 1 == args.cycles:
            break
        if STOP.wait(args.interval):
            break


if __name__ == '__main__':
    main()
