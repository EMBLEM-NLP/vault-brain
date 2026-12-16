import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { log } from 'node:console';
import { resolve } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Evidence retrieval only: no agent prompts, generated answers, or hooks.
const cases = [
  { name: 'lookup', queries: ['updateProjectV2ItemFieldValue'], expected: [['graphql', 'updateProjectV2ItemFieldValue']] },
  { name: 'paraphrase', queries: ['give an issue a parent using the REST API'], expected: [['rest-subissues', 'sub_issue_id']] },
  { name: 'multi-document', queries: ['sub_issue_id', 'single-select-option-id'], expected: [['rest-subissues', 'sub_issue_id'], ['cli', 'single-select-option-id']] },
  { name: 'unanswerable', queries: ['zzvaultbrainnonexistentfrostprotocol'], expected: [] },
];
const k = 3;
const hash = (value) => createHash('sha256').update(value).digest('hex');
const terms = (value) => [...new Set(value.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])];

function splitMarkdown(id, markdown) {
  // Intentionally simple files-only control, not a full Markdown parser.
  const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  const sections = [];
  let fenced = null;
  let current = null;
  for (const line of body.split(/\r?\n/)) {
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence && (!fenced || (fence[1][0] === fenced[0] && fence[1].length >= fenced.length && !fence[2].trim()))) {
      fenced = fenced ? null : fence[1];
    } else if (!fenced) {
      const heading = /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
      if (heading) {
        current = { noteId: id, heading: heading[1], body: '' };
        sections.push(current);
        continue;
      }
    }
    if (current) current.body += line + '\n';
  }
  return sections;
}

export function score(expected, results) {
  const hits = expected.map(([noteId, literal]) =>
    results.some((r) => r.heading && r.noteId === noteId && r.body?.toLowerCase().includes(literal.toLowerCase())),
  );
  return { matched: hits.filter(Boolean).length, required: expected.length, passed: hits.every(Boolean) && (expected.length > 0 || results.length === 0) };
}

async function run() {
  const [directory] = process.argv.slice(2);
  if (!directory) throw new Error('Usage: node examples/github-projects/compare-retrieval.mjs <captured-vault>');
  const root = resolve(directory);
  const read = (...parts) => readFile(resolve(root, ...parts));
  const receipt = JSON.parse(await read('receipt.json'));
  const sources = JSON.parse(await readFile(new URL('./sources.json', import.meta.url)));
  const manifest = await read('.brain', 'manifest.yaml');
  const entries = await readdir(resolve(root, 'Pages'), { withFileTypes: true });
  const expectedFiles = Object.keys(sources).map((id) => id + '.md').sort();
  if (entries.some((e) => !e.isFile()) || JSON.stringify(entries.map((e) => e.name).sort()) !== JSON.stringify(expectedFiles)) {
    throw new Error('Pages must contain exactly the captured public corpus');
  }
  const files = [];
  for (const [id, url] of Object.entries(sources)) {
    if (!/^[a-z0-9-]+$/.test(id)) throw new Error('Invalid source ID');
    const rawHash = hash(await read('.raw', id));
    if (receipt.sha256?.[id] !== rawHash) throw new Error('Raw capture hash mismatch: ' + id);
    const markdown = await read('Pages', id + '.md');
    files.push({ id, url, rawHash, markdownHash: hash(markdown), sections: splitMarkdown(id, markdown.toString('utf8')) });
  }
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim() !== '';
  const cli = fileURLToPath(new URL('../../dist/src/cli.js', import.meta.url));
  const client = new Client({ name: 'public-retrieval-comparison', version: '1' });
  const startedAt = new Date().toISOString();
  const stdio = new StdioClientTransport({ command: process.execPath, args: [cli, 'serve', root] });
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    const payload = JSON.parse(result.content[0]?.text ?? 'null');
    if (result.isError || payload === null) throw new Error('MCP tool failed: ' + name);
    return payload;
  };
  const results = [];
  const summaries = (rows) => rows.map(({ noteId, heading, id }) => ({ noteId, heading, ...(id ? { id } : {}) }));
  try {
    await client.connect(stdio);
    for (const test of cases) {
      const plain = [];
      const mcp = [];
      const trace = [];
      for (const query of test.queries) {
        const words = terms(query);
        const ranked = files.flatMap((f) => f.sections).map((entry) => {
          const bag = new Set(terms(entry.heading + ' ' + entry.body));
          return { entry, rank: words.filter((word) => bag.has(word)).length };
        }).filter((r) => r.rank > 0).sort((a, b) => b.rank - a.rank);
        plain.push(...ranked.slice(0, k).map(({ entry }) => entry));
        const hits = await call('search_sections', { query, k });
        const ids = hits.map((h) => h.id);
        trace.push({ tool: 'search_sections', query, ids });
        for (const id of ids.filter((id) => typeof id === 'string' && id.includes('#'))) {
          const note = await call('get_note', { id });
          if (note.id !== id || !note.heading) throw new Error('MCP heading citation mismatch: ' + id);
          trace.push({ tool: 'get_note', id });
          mcp.push(note);
        }
      }
      results.push({
        name: test.name, queries: test.queries, expected: test.expected,
        filesOnly: { ...score(test.expected, plain), citations: summaries(plain), notesScanned: files.length },
        vaultBrain: { ...score(test.expected, mcp), ...(test.expected.length === 0 ? { passed: !trace.some((row) => row.ids?.length) } : {}), citations: summaries(mcp), trace },
      });
    }
  } finally {
    await client.close();
  }
  const historical = JSON.parse(await readFile(new URL('./receipt.json', import.meta.url)));
  const baselineDifferences = files.filter((f) => historical.sha256?.[f.id] !== f.rawHash).map((f) => f.id);
  log(JSON.stringify({
    schema: 'github-projects-retrieval-comparison-v1',
    runId: randomUUID(), startedAt, finishedAt: new Date().toISOString(),
    revision, dirty, cliEntrySha256: hash(await readFile(cli)), node: process.version, k,
    baselines: { filesOnly: 'local heading sections with token overlap (ICM-inspired, no agent)', vaultBrain: 'MCP stdio search_sections + get_note (in_memory)', graphMemoryStarter: 'not run' },
    manifestSha256: hash(manifest), historicalChangedSourceIds: baselineDifferences,
    sources: files.map(({ id, url, rawHash, markdownHash }) => ({ id, url, rawHash, markdownHash })), results,
  }, null, 2));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await run();
