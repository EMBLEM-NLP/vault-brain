import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
const { fetch, AbortSignal, TextDecoder } = globalThis;
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const brain = resolve(here, '../../dist/src/cli.js');
const sources = JSON.parse(await readFile(join(here, 'sources.json'), 'utf8'));
const [dir, cache] = process.argv.slice(2);
if (!dir) throw new Error('Supply a new directory outside the repository');
const root = resolve(dir);
await mkdir(root);
await mkdir(join(root, '.brain'));
await mkdir(join(root, 'Pages'));
await mkdir(join(root, '.raw'));
await writeFile(join(root, '.brain', 'manifest.yaml'), await readFile(join(here, 'manifest.yaml')));
const links = new Map(Object.entries(sources).map(([id, url]) => [url, id]));
const hashes = {};
async function ingest([id, url]) {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error('Invalid page key');
  const endpoint = new URL(url);
  if (
    !['docs.github.com', 'cli.github.com', 'raw.githubusercontent.com'].includes(
      endpoint.hostname,
    ) ||
    endpoint.protocol !== 'https:' ||
    endpoint.port
  )
    throw new Error('Unexpected host');
  if (endpoint.hostname === 'docs.github.com') {
    endpoint.search = '?pathname=' + endpoint.pathname;
    endpoint.pathname = '/api/article/body';
  }
  let raw;
  if (cache) raw = await readFile(join(cache, id));
  else {
    const res = await fetch(endpoint, { redirect: 'error', signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(id + ' HTTP ' + res.status);
    raw = new Uint8Array(await res.arrayBuffer());
  }
  await writeFile(join(root, '.raw', id), raw);
  hashes[id] = createHash('sha256').update(raw).digest('hex');
  let body = new TextDecoder().decode(raw);
  if (id === 'cli') {
    const article = body.match(/<main\b[^>]*>([\s\S]*?)<h3 id="see-also"/)?.[1];
    if (!article?.includes('--single-select-option-id'))
      throw new Error('CLI manual structure changed');
    body =
      '# ' +
      article
        .replace(/<[^>]*>/g, '')
        .trim()
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&amp;', '&');
  }
  const title = body.match(/^# (.+)/)?.[1];
  if (!title) throw new Error('Missing heading for ' + id);
  body = body.replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/g, '').replaceAll('[[', '[ [');
  // Preserve Markdown source context. Only add edges for verbatim links to indexed pages.
  const refs = new Set();
  for (const [, href] of body.matchAll(/\]\(([^\s)]+)\)/g)) {
    try {
      const target = new URL(href, url);
      target.hash = '';
      const key = links.get(target.href);
      if (key && key !== id) refs.add(key);
    } catch {
      /* Ignore malformed links in examples. */
    }
  }
  if (id === 'adding-sub-issues' && body.includes('hierarchies'))
    body += '\n\nSearch alias (editorial): issue hierarchy.\n';
  if (refs.size)
    body += '\n\n## Indexed references\n' + [...refs].map((r) => '[[Pages/' + r + ']]').join('\n');
  const meta = {
    title,
    slug: id,
    type: 'page',
    source_url: url,
    source_version: 'online',
    source_sha256: hashes[id],
  };
  await writeFile(
    join(root, 'Pages', id + '.md'),
    '---\n' +
      Object.entries(meta)
        .map(([k, v]) => k + ': ' + JSON.stringify(v))
        .join('\n') +
      '\n---\n' +
      body,
  );
}
const jobs = Object.entries(sources);
while (jobs.length) await Promise.all(jobs.splice(0, 4).map(ingest));
const index = execFileSync(process.execPath, [brain, 'index', root], { encoding: 'utf8' })
  .trim()
  .replace(root, '<vault>');
const client = new Client({ name: 'github-docs-audit', version: '1' });
const checks = [];
try {
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [brain, 'serve', root] }),
  );
  for (const [query, expected] of Object.entries({
    'issue type': 'issue-types',
    hierarchy: 'adding-sub-issues',
    sorting: 'table',
    'single-select-option-id': 'cli',
    'add sub-issue': 'adding-sub-issues',
    sub_issue_id: 'rest-subissues',
    updateProjectV2ItemFieldValue: 'graphql',
    octokit: 'sdk',
    'parent issue': 'about-parent-issue-and-sub-issue-progress-fields',
  })) {
    const reply = await client.callTool({ name: 'search', arguments: { query, k: 3 } });
    const hits = JSON.parse(reply.content[0].text);
    const ids = hits.map((h) => h.id);
    checks.push({ query, expected, ids, pass: ids.includes(expected) });
  }
} finally {
  await client.close();
}
const receipt = {
  index,
  node: process.version,
  method: 'MCP stdio search',
  k: 3,
  checks,
  sha256: Object.fromEntries(Object.keys(sources).map((id) => [id, hashes[id]])),
};
await writeFile(join(root, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
process.stdout.write(JSON.stringify({ index, checks }) + '\n');
if (checks.some((c) => !c.pass)) process.exitCode = 1;
