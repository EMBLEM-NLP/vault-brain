"""Plan reviewed Vault Brain tasks. Explicit --run creates local Codex workers."""
import argparse
import json
import os
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

REPO = 'EMBLEM-NLP/vault-brain'
TASKS = {int(k): v for k, v in json.loads(
    Path(__file__).with_name('agent-tasks.json').read_text()).items()}


def output(*cmd):
    return subprocess.check_output(cmd, text=True).strip()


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


def plan(rows, root, reviews=None):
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
        if (root / str(n)).exists():
            return 'reserved locally'
        pending = [d for d in deps if issues.get(d, {}).get('state') != 'closed'
                   or issues[d].get('state_reason') != 'completed'
                   or issues[d]['title'] != TASKS[d][0]]
        return 'waiting for ' + str(pending) if pending else 'ready'
    return {n: status(n) for n in TASKS}


def worker(n, root, sha):
    folder = root / str(n)
    folder.mkdir(mode=0o700, parents=True, exist_ok=False)
    tree = folder / 'work'
    result = folder / 'report.md'
    receipt = folder / 'receipt.json'
    record = dict(issue=n, base=sha, state='started')
    receipt.write_text(json.dumps(record))
    prompt = f"""Work only on {REPO} #{n}. Follow AGENTS.md. Scope:
{TASKS[n][0]}
{TASKS[n][2]}
Use only local public fixtures. If outside evidence is needed, report blocked.
Do not access private vaults, use remote tools, change credentials, publish,
commit, push, modify GitHub or spawn workers. Leave edits in this worktree.
Run relevant checks and report changed paths, results, limitations and blockers."""
    try:
        output('git', 'worktree', 'add', '--detach', str(tree), sha)
        env = {k: v for k, v in os.environ.items()
               if k in ('HOME', 'PATH', 'LANG', 'TMPDIR', 'CODEX_HOME')}
        with (folder / 'run.log').open('w') as log:
            subprocess.run(['codex', 'exec', '--ephemeral', '--sandbox',
                            'workspace-write', '-o', str(result), '-'],
                           cwd=tree, input=prompt, text=True, env=env,
                           stdout=log, stderr=subprocess.STDOUT,
                           check=True, timeout=1800)
        if not result.is_file() or not result.read_text().strip():
            raise RuntimeError('missing worker report')
        record.update(state='needs review',
                      changes=output('git', '-C', str(tree), 'status', '--short'))
    except Exception as exc:
        record.update(state='failed', error=str(exc))
        raise
    finally:
        receipt.write_text(json.dumps(record, indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run', type=int, nargs='+', choices=TASKS)
    parser.add_argument('--jobs', type=int, choices=[1, 2, 3], default=1)
    args = parser.parse_args()
    root = Path(output('git', 'rev-parse', '--git-common-dir')).resolve() / 'vault-workers'
    rows = read_issues()
    queue = plan(rows, root, open_reviews())
    for n, status in queue.items():
        print(f'#{n} {status} | {TASKS[n][0]}')
    if not args.run:
        return
    if len(set(args.run)) != len(args.run) or any(queue[n] != 'ready' for n in args.run):
        parser.error('select unique ready tasks only')
    if output('gh', 'repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner') != REPO:
        parser.error('unexpected repository')
    # Recheck after repository validation before reserving a batch.
    fresh = plan(read_issues(), root, open_reviews())
    if any(fresh[n] != 'ready' for n in args.run):
        parser.error('issue eligibility changed during dispatch')
    sha = output('git', 'rev-parse', 'HEAD')
    print('Review results under', root, flush=True)
    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        list(pool.map(lambda n: worker(n, root, sha), args.run))


if __name__ == '__main__':
    main()
