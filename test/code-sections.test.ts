import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import Database from 'better-sqlite3';
import { chunkBody } from '../src/chunk.js';
import { createSchema, indexVault, searchSections } from '../src/db.js';
import { parseCommonMarkLinks, parseWikilinks } from '../src/links.js';
import { buildServer } from '../src/mcp/server.js';
import { searchSectionsInMemory } from '../src/retrieve.js';
import { loadVault } from '../src/vault.js';

const literal = '[[Ghost]] [example](Ghost.md "fake")';
const examples = [
  '    ## Indented',
  '    ' + literal,
  '',
  '````sh',
  '## Phantom',
  '```',
  '  deploy --name "quartzsignal" \\',
  '    --mode preview',
  literal,
  '````',
  '~~~',
  '### More',
  literal,
  '~~~',
].join('\r\n');

test('only top-level ATX sections consume anchors and preserve original code', () => {
  const lead = '# Title\r\nSubtitle\r\n--------\r\n> ## Quote\r\n- ## List';
  const tail = '~~~sh\r\n## Run it\r\n' + literal + '  ';
  const body = [lead, '## Run it', '', examples, '   ###### Run it ###', tail].join('\r\n');
  assert.deepEqual(
    chunkBody('n', body).map((c) => [c.id, c.level, c.ord, c.body]),
    [
      ['n', 0, 0, lead],
      ['n#run-it', 2, 1, examples],
      ['n#run-it-2', 6, 2, tail],
    ],
  );
});

test('both link styles ignore code blocks and keep adjacent real links', () => {
  const body = [
    '[[Before#Part|label]]',
    '',
    examples,
    '[after](After.md#part "next")',
    '    [[Continuation]] [also](Also.md)',
    '```',
    literal,
  ].join('\n');
  assert.deepEqual(parseWikilinks(body), [
    { target: 'Before', anchor: 'Part' },
    { target: 'Continuation', anchor: undefined },
  ]);
  assert.deepEqual(parseCommonMarkLinks(body), [
    { target: 'After', relation: 'next' },
    { target: 'Also', relation: undefined },
  ]);
});

test('code search cites the complete enclosing section through SQLite, memory and read-only MCP', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'code-sections-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, '.brain'));
  await writeFile(
    path.join(root, '.brain', 'manifest.yaml'),
    `spec_version: 1
vault: { name: synthetic }
links: { style: wikilink, id_field: slug }
taxonomy: { folders: { 'docs/': note } }
frontmatter: { all: [], by_type: {} }
retrieval: { chunk: by-heading }
`,
  );
  await writeFile(
    path.join(root, 'Guide.md'),
    ['---', 'slug: guide', '---', '# Guide', '## Run it', examples, '## Next', '[[Real]]'].join(
      '\r\n',
    ),
  );
  for (const name of ['Real', 'Ghost']) await writeFile(path.join(root, name + '.md'), name);
  const model = await loadVault(root);
  assert.deepEqual(model.byId.get('guide')?.outlinks, ['Real']);
  assert.equal(model.backlinks.has('Ghost'), false);
  const db = new Database(':memory:');
  t.after(() => db.close());
  createSchema(db);
  indexVault(model, db);
  const query = 'quartzsignal';
  const citation = { id: 'guide#run-it', noteId: 'guide', path: 'Guide', heading: 'Run it' };
  const server = buildServer(model, db);
  const [transport, peer] = InMemoryTransport.createLinkedPair();
  await server.connect(peer);
  const client = new Client({ name: 'citation-test', version: '1' });
  t.after(() => client.close());
  await client.connect(transport);
  assert.ok(!(await client.listTools()).tools.some((tool) => tool.name === 'write_note'));
  async function call(name: string, args: Record<string, string>, error = false) {
    const reply = await client.callTool({ name, arguments: args });
    assert.equal(Boolean(reply.isError), error);
    const [item] = reply.content as Array<{ type: string; text: string }>;
    assert.equal(item.type, 'text');
    return JSON.parse(item.text);
  }
  const hits = await call('search_sections', { query });
  for (const result of [
    searchSectionsInMemory(model, query),
    searchSections(db, query, 10),
    hits,
  ]) {
    assert.equal(result.length, 1);
    const { id, noteId, path, heading, anchor } = result[0];
    assert.deepEqual({ id, noteId, path, heading, anchor }, { ...citation, anchor: 'run-it' });
  }
  assert.deepEqual(await call('get_note', { id: hits[0].id }), { ...citation, body: examples });
  const missing = await call('get_note', { id: 'guide#phantom' }, true);
  assert.equal(missing.code, 'ANCHOR_NOT_FOUND');
});
