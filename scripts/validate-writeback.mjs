import assert from 'node:assert/strict';
import console from 'node:console';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const runtimeRoot = fileURLToPath(new URL('../', import.meta.url));
const loader = path.join(runtimeRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');
const cli = path.join(runtimeRoot, 'src', 'cli.ts');
const result = {};
const sandbox = await mkdtemp(path.join(tmpdir(), 'vault-brain-writeback-'));
const vault = path.join(sandbox, 'fixture');
const notes = path.join(vault, 'Notes');
const fresh = path.join(notes, 'fixture-append.md');
const seed = path.join(notes, 'seed-note.md');
const contents = '---\ntype: note\nslug: seed-note\n---\n# Seed Note\n\nseedbaselinezeta\n';
const overlay = 'fixturechangesigma';
const args = (command) => ['--import', loader, cli, command, vault];
let client;
let transport;

function index() {
  const command = spawnSync(process.execPath, args('index'), {
    cwd: sandbox,
    encoding: 'utf8',
    timeout: 20_000,
  });
  assert.equal(command.status, 0, command.stderr || command.error?.message);
}
async function connect() {
  client = new Client({ name: 'writeback-gate', version: '1.0.0' });
  transport = new StdioClientTransport({
    command: process.execPath,
    args: args('serve'),
    cwd: sandbox,
    stderr: 'pipe',
  });
  await client.connect(transport, { timeout: 20_000 });
}
async function close() {
  if (client) await client.close();
  if (transport) await transport.close();
  client = undefined;
  transport = undefined;
}
async function call(name, toolArgs) {
  const reply = await client.callTool({ name, arguments: toolArgs }, undefined, {
    timeout: 20_000,
  });
  const first = reply.content?.[0];
  assert.equal(first?.type, 'text', 'expected a JSON text response');
  return { body: JSON.parse(first.text), protocolError: reply.isError === true };
}

try {
  await mkdir(path.join(vault, '.brain'), { recursive: true });
  await mkdir(notes);
  await writeFile(seed, contents);
  await writeFile(
    path.join(vault, '.brain', 'manifest.yaml'),
    `spec_version: 1
vault: { name: writeback-fixture }
links: { style: wikilink, resolution: path-qualified, id_field: slug }
taxonomy:
  folders:
    Notes/: note
frontmatter:
  all: [type, slug]
  by_type: {}
retrieval: { chunk: by-heading }
`,
  );
  index();
  await connect();

  const discovered = await client.listTools();
  if (!discovered.tools.some((tool) => tool.name === 'write_note')) {
    let denied = false;
    try {
      const reply = await client.callTool({
        name: 'write_note',
        arguments: { type: 'note', title: 'Fixture Append', body: overlay },
      });
      denied = reply.isError === true;
    } catch {
      denied = true;
    }
    assert.ok(denied, 'Unregistered write tool must be denied');
    assert.equal(await readFile(seed, 'utf8'), contents);
    assert.deepEqual(await readdir(notes), ['seed-note.md']);
    assert.deepEqual((await call('search_sections', { query: overlay })).body, []);
    result.defaultReadOnly = true;
    result.denialSignaledAsMcpError = true;
    result.writePathChecks = 'BLOCKED: no authorized MCP write path';
    result.expansionGate = 'BLOCKED: authorized write-back controls not established';
    process.exitCode = 1;
  } else {
  const invalid = await call('write_note', {
    type: 'not-a-note',
    title: 'Not approved',
    body: overlay,
  });
  assert.ok(invalid.protocolError || invalid.body.error);
  assert.deepEqual(await readdir(notes), ['seed-note.md']);
  result.invalidTypeNoMutation = true;

  if (process.platform === 'win32' || process.getuid?.() === 0) {
    result.hostPermissionDenied = 'not-verified: requires an unprivileged POSIX process';
  } else {
    await chmod(notes, 0o555);
    try {
      const denied = await call('write_note', {
        type: 'note',
        title: 'Fixture Append',
        body: overlay,
      });
      assert.ok(denied.protocolError || /EACCES|EPERM/.test(denied.body.error ?? ''));
      assert.deepEqual(await readdir(notes), ['seed-note.md']);
      assert.deepEqual((await call('search_sections', { query: overlay })).body, []);
      result.hostPermissionDenied = true;
      result.denialSignaledAsMcpError = denied.protocolError;
    } finally {
      await chmod(notes, 0o755);
    }
  }

  const allowed = await call('write_note', {
    type: 'note',
    title: 'Fixture Append',
    body: overlay,
  });
  assert.equal(allowed.body.written, 'Notes/fixture-append.md');
  assert.ok((await readFile(fresh, 'utf8')).includes(overlay));
  assert.ok(
    (await call('search_sections', { query: overlay })).body.some(
      (hit) => hit.noteId === 'fixture-append',
    ),
  );
  result.allowedWritePersistedAndIndexed = true;

  const collision = await call('write_note', { type: 'note', title: 'Seed Note', body: overlay });
  const seedAfterWrite = await readFile(seed, 'utf8');
  result.existingNoteProtected =
    (collision.protocolError || Boolean(collision.body.error)) && seedAfterWrite === contents;
  result.collisionChangedOriginalBytes = seedAfterWrite !== contents;

  // This is an operator rollback, not an MCP capability. Stop the server first.
  await close();
  await writeFile(seed, contents);
  await rm(fresh);
  index();
  await connect();
  assert.equal(await readFile(seed, 'utf8'), contents);
  assert.deepEqual(await readdir(notes), ['seed-note.md']);
  const oldHits = (await call('search_sections', { query: 'seedbaselinezeta' })).body;
  assert.ok(oldHits.some((hit) => hit.noteId === 'seed-note'));
  assert.deepEqual((await call('search_sections', { query: overlay })).body, []);
  result.manualRollbackRestoredBytesAndSearch = true;
  // A host identity is not per-caller authorization, and this gate does not
  // demonstrate an audit/review receipt or transactional rollback.
  result.expansionGate =
    'BLOCKED: per-caller authorization and review/rollback guarantees not established';
  process.exitCode = 1;
  }
} catch (error) {
  result.expansionGate = 'COULD NOT CHECK: operational test did not finish';
  result.error = String(error);
  process.exitCode = 2;
} finally {
  try {
    await close();
  } finally {
    await rm(sandbox, { recursive: true, force: true });
    console.log(JSON.stringify(result, null, 2));
  }
}
