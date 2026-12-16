import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const repo = fileURLToPath(new URL('../', import.meta.url));
const cli = path.join(repo, 'src', 'cli.ts');
const loader = path.join(repo, 'node_modules', 'tsx', 'dist', 'loader.mjs');

async function snapshotVault(root: string) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = new Map<string, Buffer>();
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    files.set(path.relative(root, file), await readFile(file));
  }
  return files;
}

for (const index of ['absent', 'valid', 'corrupt'] as const) {
  test(`serve: ${index} disk index does not change the read-only stdio contract`, async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'vault-brain-serve-'));
    const vault = path.join(workspace, 'vault copy');
    const brain = path.join(vault, '.brain');
    const db = path.join(brain, 'vault-brain.sqlite');
    const client = new Client({ name: 'serve-test', version: '1' });
    try {
      await cp(path.join(repo, 'examples', 'sample-vault'), vault, {
        recursive: true,
        filter: (file) => !path.basename(file).startsWith('vault-brain.sqlite'),
      });
      if (index === 'valid') {
        const setup = spawnSync(process.execPath, ['--import', loader, cli, 'index', vault], {
          cwd: workspace,
        });
        assert.equal(setup.status, 0, setup.stderr?.toString());
      } else if (index === 'corrupt') {
        await writeFile(db, 'not an SQLite database');
      }
      const before = await snapshotVault(vault);
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [
          '--import',
          loader,
          cli,
          'serve',
          vault,
          ...(index === 'corrupt' ? ['--read-only'] : []),
        ],
        cwd: workspace,
        stderr: 'pipe',
      });
      let stderr = '';
      transport.stderr?.on('data', (chunk) => {
        stderr += String(chunk);
      });
      await client.connect(transport, { timeout: 10000 });
      const inventory = await client.listTools();
      assert.equal(
        inventory.tools.some((tool) => tool.name === 'write_note'),
        false,
      );
      const fetchNote = (id: string) => client.callTool({ name: 'get_note', arguments: { id } });
      const valid = await fetchNote('key_keyword_store#syntax');
      assert.notEqual(valid.isError, true);
      assert.match(JSON.stringify(valid.content), /Syntax/);
      for (const [id, code] of [
        ['missing-note', 'NOTE_NOT_FOUND'],
        ['key_keyword_store#missing-anchor', 'ANCHOR_NOT_FOUND'],
      ]) {
        const invalid = await fetchNote(id);
        assert.equal(invalid.isError, true);
        assert.match(JSON.stringify(invalid.content), new RegExp(code));
      }
      const empty = await client.callTool({
        name: 'search_sections',
        arguments: { query: 'zzzxalphawrongcorpus314159' },
      });
      assert.notEqual(empty.isError, true);
      assert.deepEqual(empty.content, [{ type: 'text', text: '[]' }]);
      const write = await client.callTool({ name: 'write_note', arguments: {} });
      assert.equal(write.isError, true);
      await client.close();
      assert.deepEqual(await snapshotVault(vault), before);
      assert.doesNotMatch(stderr, /SQLITE|not a database|\n\s+at /i);
    } finally {
      await client.close();
      await rm(workspace, { recursive: true, force: true });
    }
  });
}

test('serve: explicit write mode and unknown arguments fail before loading a vault', () => {
  for (const args of [['--allow-writes'], ['--typo'], ['one', 'two']]) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', cli, 'serve', ...args], {
      cwd: repo,
      encoding: 'utf8',
    });
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^usage: brain serve/);
  }
});
