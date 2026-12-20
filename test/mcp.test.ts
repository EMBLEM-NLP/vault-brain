import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createSchema, indexVault } from '../src/db.js';
import { loadVault } from '../src/vault.js';
import { buildServer } from '../src/mcp/server.js';

const SAMPLE_VAULT = path.join(fileURLToPath(import.meta.url), '../../examples/sample-vault');

/** Spin up the real MCP server over an in-memory transport and connect a client. */
async function connect(prepare?: (model: Awaited<ReturnType<typeof loadVault>>) => void) {
  const model = await loadVault(SAMPLE_VAULT);
  prepare?.(model);
  const db = new Database(':memory:');
  createSchema(db);
  indexVault(model, db);
  const server = buildServer(model, db);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await client.connect(clientTransport); // performs the initialize handshake
  return { client, db };
}

/** Tool results are a JSON document inside a single text content block. */
function parse(res: { content: Array<{ type: string; text?: string }> }): unknown {
  assert.equal(res.content[0].type, 'text');
  return JSON.parse(res.content[0].text ?? '');
}

test('MCP: initialize handshake + tools/list exposes the documented tools', async () => {
  const { client, db } = await connect();
  const { tools } = await client.listTools();
  const names = new Set(tools.map((t) => t.name));
  for (const expected of [
    'search',
    'search_with_context',
    'search_sections',
    'list_facets',
    'get_note',
    'neighbours',
    'backlinks',
    'related',
    'relations',
    'list_vaults',
  ]) {
    assert.ok(names.has(expected), `tools/list missing ${expected}`);
  }
  assert.equal(names.has('write_note'), false, 'MCP must not expose note writes');
  let denied = false;
  try {
    const reply = await client.callTool({
      name: 'write_note',
      arguments: { type: 'note', title: 'Denied', body: 'must not write' },
    });
    denied = reply.isError === true;
  } catch {
    denied = true;
  }
  assert.ok(denied, 'unregistered write tool must fail at protocol level');
  await client.close();
  db.close();
});

test('MCP: search tool returns structured hits over the protocol', async () => {
  const { client, db } = await connect();
  const res = await client.callTool({ name: 'search', arguments: { query: 'store a preset' } });
  const hits = parse(res as never) as Array<{ id: string }>;
  assert.ok(Array.isArray(hits) && hits.length > 0, 'expected hits');
  assert.ok(
    hits.some((h) => h.id === 'key_keyword_store' || h.id === 'key_presets_create'),
    `expected store/preset note, got ${hits.map((h) => h.id).join(', ')}`,
  );
  await client.close();
  db.close();
});

test('MCP: search_with_context returns the graph parent over the protocol', async () => {
  const { client, db } = await connect();
  const res = await client.callTool({
    name: 'search_with_context',
    arguments: { query: 'create presets' },
  });
  const hits = parse(res as never) as Array<{
    id: string;
    context?: { parent?: Array<{ id: string }> };
  }>;
  const page = hits.find((h) => h.id === 'key_presets_create');
  assert.ok(page, 'expected the Create Presets page in results');
  assert.ok(
    page.context?.parent?.some((p) => p.id === 'key_presets'),
    'expected the parent section in the hit context',
  );
  await client.close();
  db.close();
});

test('MCP: get_note fetches a note, and an unknown tool errors', async () => {
  const { client, db } = await connect();
  const note = parse((await client.callTool({
    name: 'get_note',
    arguments: { id: 'key_keyword_store' },
  })) as never) as { id?: string; body?: string };
  assert.equal(note.id, 'key_keyword_store');
  assert.ok((note.body ?? '').length > 0);

  // An unregistered tool must surface an error — either a protocol rejection or
  // an isError result, depending on SDK version.
  let errored = false;
  try {
    const r = (await client.callTool({ name: 'does_not_exist', arguments: {} })) as {
      isError?: boolean;
    };
    errored = r.isError === true;
  } catch {
    errored = true;
  }
  assert.ok(errored, 'calling an unregistered tool should error');
  await client.close();
  db.close();
});

test('MCP: missing note and anchor are typed failures, while no hits is success', async () => {
  const { client, db } = await connect();
  try {
    for (const [id, code] of [
      ['nonexistent-note-xyz', 'NOTE_NOT_FOUND'],
      ['key_keyword_store#nonexistent-anchor-xyz', 'ANCHOR_NOT_FOUND'],
    ]) {
      const reply = await client.callTool({ name: 'get_note', arguments: { id } });
      assert.equal(reply.isError, true);
      assert.equal((parse(reply as never) as { code: string }).code, code);
    }
    const reply = await client.callTool({ name: 'search', arguments: { query: 'zzzznotapresentterm' } });
    assert.notEqual(reply.isError, true);
    assert.deepEqual(parse(reply as never), []);
  } finally {
    await client.close();
    db.close();
  }
});

test('MCP: unavailable index does not masquerade as no matches', async () => {
  const { client, db } = await connect();
  db.close();
  try {
    for (const name of ['search', 'search_with_context', 'search_sections']) {
      const reply = await client.callTool({ name, arguments: { query: 'store preset' } });
      assert.equal(reply.isError, true);
      assert.equal((parse(reply as never) as { code: string }).code, 'INDEX_OR_RETRIEVAL_FAILED');
    }
  } finally {
    await client.close();
  }
});

test('MCP: exact flags outrank lexical lookalikes and carry honest citations', async () => {
  const { client, db } = await connect((model) => {
    const base = model.notes[0];
    const add = (id: string, body: string, sourceUrl: string) => {
      const note = {
        ...base, id, path: id, type: 'reference', title: id, summary: id, body,
        frontmatter: { source_url: sourceUrl },
      };
      model.notes.push(note);
      model.byId.set(id, note);
    };
    add('lookalike', '## Single select option id\nUse --example-single-select-option-id and --single-select-option-id-extra.', 'https://example.org/decoy');
    add('command', '## \\-\\-single\\-select\\-option\\-id\nSelect an option using its identifier.', 'https://example.org/command#unverified');
    add('verified', '## Options\nUse \\-\\-allow\\-escape\\-sequences once.', 'https://example.org/verified');
    model.sectionSources = new Map([['verified#options', 'https://example.org/verified#actual-heading']]);
  });
  try {
    for (const [query, expected, url, scope] of [
      ['single-select-option-id', 'command', 'https://example.org/command', 'page'],
      ['\\-\\-single\\-select\\-option\\-id', 'command', 'https://example.org/command', 'page'],
      ['--single-select-option-id', 'command', 'https://example.org/command', 'page'],
      ['allow-escape-sequences', 'verified', 'https://example.org/verified#actual-heading', 'original-fragment'],
    ]) {
      const res = await client.callTool({ name: 'search_sections', arguments: { query, k: 1 } });
      assert.notEqual(res.isError, true);
      const hits = parse(res as never) as Array<{ noteId: string; sourceUrl: string; citationScope: string; snippet: string }>;
      assert.equal(hits[0].noteId, expected);
      assert.equal(hits[0].sourceUrl, url);
      assert.equal(hits[0].citationScope, scope);
      assert.ok(hits[0].snippet.includes('\\-\\-'), 'keep the original Markdown in the excerpt');
    }
  } finally {
    await client.close();
    db.close();
  }
});
