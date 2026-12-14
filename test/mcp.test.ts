import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createSchema, indexVault } from '../src/db.js';
import { loadVault } from '../src/vault.js';
import { buildServer } from '../src/mcp/server.js';

const SAMPLE_VAULT = path.join(fileURLToPath(import.meta.url), '../../examples/sample-vault');

/** Spin up the real MCP server over an in-memory transport and connect a client. */
async function connect(allowWrites = false) {
  const model = await loadVault(SAMPLE_VAULT);
  const db = new Database(':memory:');
  createSchema(db);
  indexVault(model, db);
  const server = buildServer(model, db, { allowWrites });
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
  assert.ok(!names.has('write_note'));
  await client.close();
  db.close();
});

test('MCP: an explicit write opt-in exposes write_note', async (t) => {
  const { client, db } = await connect(true);
  t.after(async () => {
    await client.close();
    db.close();
  });
  const { tools } = await client.listTools();
  assert.ok(tools.some(({ name }) => name === 'write_note'));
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

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliArgs = [
  '--import', path.join(repoRoot, 'node_modules/tsx/dist/loader.mjs'),
  path.join(repoRoot, 'src/cli.ts'), 'serve',
];

async function snapshot(root: string) {
  const files: Record<string, string> = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files[path.relative(root, file)] = (await readFile(file)).toString('base64');
  }
  return files;
}

test('CLI stdio: default and explicit read-only reject writes and leave the vault untouched', async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'vault-brain-readonly-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const root = path.join(scratch, 'vault copy');
  await cp(SAMPLE_VAULT, root, { recursive: true, filter: (p) => !p.includes('vault-brain.sqlite') });
  const beforeIndex = await snapshot(root);

  async function assertReadOnly(args: string[]) {
    const client = new Client({ name: 'read-only-stdio-test', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [...cliArgs, root, ...args],
      cwd: scratch,
      stderr: 'pipe',
    });
    try {
      await client.connect(transport, { timeout: 10_000 });
      const { tools } = await client.listTools();
      assert.ok(!tools.some(({ name }) => name === 'write_note'));
      const getNote = parse(await client.callTool({
        name: 'get_note', arguments: { id: 'key_keyword_store' },
      }) as never) as { id: string };
      assert.equal(getNote.id, 'key_keyword_store');
      let rejected = false;
      try {
        const result = await client.callTool({
          name: 'write_note',
          arguments: { type: 'keyword', title: 'Store', body: 'Mutation canary' },
        });
        rejected = result.isError === true;
      } catch (err) {
        assert.match(String(err), /write_note|not found|unknown tool/i);
        rejected = true;
      }
      assert.ok(rejected, 'the direct write call must be rejected');
    } finally {
      await client.close();
      await transport.close();
    }
  }

  await assertReadOnly([]);
  assert.deepEqual(await snapshot(root), beforeIndex);
  // Sentinel bytes prove that the read-only path ignores even a present disk index.
  await writeFile(path.join(root, '.brain', 'vault-brain.sqlite'), 'deliberately not a database');
  const withIndex = await snapshot(root);
  await assertReadOnly(['--read-only']);
  assert.deepEqual(await snapshot(root), withIndex);

  for (const flags of [['--read-only', '--allow-writes'], ['--allow-write']]) {
    const result = spawnSync(process.execPath, [...cliArgs, root, ...flags], {
      cwd: scratch, encoding: 'utf8', timeout: 10_000,
    });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /usage: brain serve/);
  }
  assert.deepEqual(await snapshot(root), withIndex);
});
