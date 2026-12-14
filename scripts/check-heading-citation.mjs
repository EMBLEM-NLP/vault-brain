import assert from 'node:assert/strict';
import console from 'node:console';
import process from 'node:process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import matter from 'gray-matter';

const [vaultArg, query, noteFile, noteId, heading, anchor] = process.argv.slice(2);
if (![vaultArg, query, noteFile, noteId, heading, anchor].every(Boolean)) {
  console.error(
    'Usage: node scripts/check-heading-citation.mjs <vault-copy> <query> <relative-note.md> <note-id> <heading> <anchor>',
  );
  process.exit(2);
}
const root = path.resolve(vaultArg);
const repo = fileURLToPath(new URL('../', import.meta.url));
const input = path.resolve(root, noteFile);
assert.ok(!path.isAbsolute(noteFile) && path.relative(root, input).split(path.sep)[0] !== '..');
assert.ok(input.endsWith('.md'));
const raw = await readFile(input, 'utf8');
const lines = matter(raw).content.replaceAll('\r\n', '\n').split('\n');
const headings = (line) => /^(#{2,6})\s+(.+?)\s*$/.exec(line)?.[2];
const at = lines.flatMap((line, index) => (headings(line) === heading ? [index] : []));
assert.equal(at.length, 1, 'Expected one exact heading in source');
const end = lines.findIndex((line, index) => index > at[0] && Boolean(headings(line)));
const expected = lines
  .slice(at[0] + 1, end === -1 ? undefined : end)
  .join('\n')
  .trim();
assert.ok(expected, 'No source text below expected heading');
const transport = new StdioClientTransport({
  command: process.execPath,
  cwd: path.dirname(root),
  args: [
    '--import',
    path.join(repo, 'node_modules/tsx/dist/loader.mjs'),
    path.join(repo, 'src/cli.ts'),
    'serve',
    root,
  ],
  stderr: 'ignore',
});
const client = new Client({ name: 'heading-citation-check', version: '1.0.0' });
const call = async (name, args = {}) => {
  const reply = await client.callTool({ name, arguments: args });
  assert.ok(!reply.isError, name + ' failed');
  return JSON.parse(reply.content[0].text);
};
try {
  await client.connect(transport);
  const vaults = await call('list_vaults');
  assert.equal(vaults.length, 1, 'Expected one vault per process');
  assert.equal(path.resolve(vaults[0].root), root, 'Wrong vault root');
  const id = noteId + '#' + anchor;
  const hits = await call('search_sections', { query, k: 20 });
  const rank = hits.findIndex((hit) => hit.id === id) + 1;
  assert.ok(rank > 0, 'Exact citation not found among the first 20 hits');
  const note = await call('get_note', { id });
  const expectedPath = path.relative(root, input).split(path.sep).join('/').slice(0, -3);
  assert.ok(
    note.id === id &&
      note.noteId === noteId &&
      note.path === expectedPath &&
      note.heading === heading &&
      note.body === expected,
    'Citation identity or body differed from source',
  );
  const missing = await client.callTool({
    name: 'get_note',
    arguments: { id: noteId + '#alpha-nonexistent-heading-2026' },
  });
  assert.equal(missing.isError, true, 'Missing anchor must signal an MCP failure');
  assert.equal(JSON.parse(missing.content[0].text).code, 'ANCHOR_NOT_FOUND');
  assert.deepEqual(
    await call('search_sections', { query: 'zzzxalphawrongcorpus314159', k: 10 }),
    [],
    'Out-of-scope sentinel unexpectedly matched',
  );
  console.log(
    JSON.stringify({ status: 'pass', rank, citationExact: true, negativeControls: true }),
  );
} finally {
  await client.close();
}
