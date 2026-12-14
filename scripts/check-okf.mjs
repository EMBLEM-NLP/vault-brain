import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

const spec = {
  version: '0.3',
  revision: '527e81aff55992be21507e97004286789126f88c',
  url: 'https://github.com/open-knowledge-format/open-knowledge-format/blob/527e81aff55992be21507e97004286789126f88c/SPEC.md',
};
const checks = [];
const repo = fileURLToPath(new URL('../', import.meta.url));
const entry = path.join(repo, 'src', 'cli.ts');
const require = createRequire(import.meta.url);
const timeout = 10_000;
let workspace;
let loader;
let Client;
let StdioClientTransport;

const baseManifest = (name, style) => `spec_version: 1
vault: { name: ${name} }
links: { style: ${style}, id_field: slug }
taxonomy:
  folders: { 'zones/': reference }
frontmatter: { all: [type], by_type: {} }
`;

function concept(title, body, extra = '') {
  return `---\ntype: Outside Taxonomy\ntitle: ${title}\n${extra}---\n\n${body}\n`;
}

async function fixture(root, files) {
  for (const [name, data] of Object.entries(files)) {
    const file = path.join(root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data, 'utf8');
  }
}

function run(args, cwd) {
  const result = spawnSync(process.execPath, ['--import', loader, entry, ...args], {
    cwd,
    encoding: 'utf8',
    timeout,
  });
  if (result.error || result.signal)
    throw result.error ?? new Error(`CLI terminated: ${result.signal}`);
  return result;
}

function requireSuccess(result) {
  assert.equal(result.status, 0, result.stderr.trim().split('\n')[0] || 'CLI failed');
}

async function withMcp(root, consume) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', loader, entry, 'serve', root],
    cwd: workspace,
    stderr: 'pipe',
  });
  let diagnostics = '';
  transport.stderr?.on('data', (chunk) => {
    if (diagnostics.length < 2_048) diagnostics += String(chunk);
  });
  const client = new Client({ name: 'vault-brain-okf-gate', version: '1.0.0' });
  try {
    try {
      await client.connect(transport, { timeout });
    } catch (error) {
      const firstLine = diagnostics.trim().split('\n')[0];
      if (firstLine) throw new Error(firstLine, { cause: error });
      throw error;
    }
    return await consume(async (name, args) => {
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout });
      assert.equal(Boolean(result.isError), false, `${name} tool returned an error`);
      const raw = result.content?.find((item) => item.type === 'text')?.text;
      assert.ok(raw, `${name} tool returned no text payload`);
      return JSON.parse(raw);
    });
  } finally {
    await transport.close();
  }
}

async function check(id, stage, probe) {
  try {
    await probe();
    checks.push({ id, stage, status: 'pass' });
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    checks.push({
      id,
      stage,
      status: 'fail',
      detail: message.replaceAll(workspace ?? repo, '<fixture>'),
    });
    return false;
  }
}

const notes = {
  'index.md':
    '---\nokf_version: "0.3"\n---\n\n# Bundle index\n\n* [Source](zones/b/source.md) - test concept\n',
  'log.md': '# Bundle log\n\n## 2026-12-14\n* Created fixture.\n',
  'zones/b/index.md': '# Subdirectory index\n\n* [Source](source.md) - test concept\n',
  'zones/b/log.md': '# Subdirectory log\n\n## 2026-12-14\n* Created test notes.\n',
  'zones/a/peer.md': concept('Decoy peer', 'Sibling basename decoy.'),
  'zones/b/peer.md': concept('Correct peer', 'Expected same-directory target.'),
  'zones/b/root-target.md': concept('Expected root', 'Expected bundle-root target.'),
  'zones/a/root-target.md': concept('Decoy root', 'Root basename decoy.'),
  'zones/shared/parent.md': concept('Parent', 'Parent-directory target.'),
  'zones/shared/name with space.md': concept('Encoded', 'Percent-encoded target.'),
  'zones/shared/reference.md': concept('Reference', 'Reference-style Markdown target.'),
  'zones/shared/code-only.md': concept('Code-only', 'A link shown only in code must not resolve.'),
  'zones/shared/broken.md': concept('Wrong broken', 'Basename for a link to a missing directory.'),
  'zones/shared/case.md': concept('Wrong case', 'Case-sensitive path mismatch must not resolve.'),
  'zones/a/outside.md': concept('Wrong outside', 'Basename for a path escaping the bundle.'),
  'zones/b/source.md': concept(
    'Synthetic source',
    [
      'Quorvex audit marker.',
      '[relative sibling](./peer.md)',
      '[bundle root](/zones/b/root-target.md)',
      '[parent directory](../shared/parent.md)',
      '[encoded path](../shared/name%20with%20space.md)',
      '[reference-style link][related]',
      '',
      '[related]: ../shared/reference.md',
      '',
      '[broken target](./missing/broken.md)',
      '[wrong case](../SHARED/case.md)',
      '[outside](../../../outside.md)',
      '`[inside code](../shared/code-only.md)`',
    ].join('\n'),
    'x-vault-brain-canary: preserved\n',
  ),
  'readme-not-a-concept.md': '# Supplemental file without type or frontmatter\n',
};

async function main() {
  workspace = await mkdtemp(path.join(tmpdir(), 'vault-brain-okf-'));
  const control = path.join(workspace, 'control');
  const raw = path.join(workspace, 'okf');
  const adapted = path.join(workspace, 'diagnostic-with-manifest');
  await fixture(control, {
    '.brain/manifest.yaml': baseManifest('gate-control', 'wikilink'),
    'zones/source.md': concept('Control origin', 'Lyrvex control marker. [[zones/target]]'),
    'zones/target.md': concept('Control target', 'Existing engine link target.'),
  });
  await fixture(raw, notes);
  await fixture(adapted, {
    ...notes,
    '.brain/manifest.yaml': baseManifest('gate-diagnostic', 'commonmark'),
  });
  loader = require.resolve('tsx');
  ({ Client } = await import('@modelcontextprotocol/sdk/client/index.js'));
  ({ StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js'));

  const controlCli = await check('engine-control-cli', 'control', () => {
    requireSuccess(run(['index', control], workspace));
    const result = run(['query', control, 'Lyrvex'], workspace);
    requireSuccess(result);
    assert.match(result.stdout, /zones\/source/);
  });
  const controlMcp = await check('engine-control-mcp', 'control', () =>
    withMcp(control, async (call) => {
      const note = await call('get_note', { id: 'zones/source' });
      assert.deepEqual(note.outlinks, ['zones/target']);
    }),
  );
  if (!controlCli || !controlMcp) return 'error';

  const imported = await check('manifest-free-okf-cli-index-and-query', 'required', () => {
    requireSuccess(run(['index', raw], workspace));
    const result = run(['query', raw, 'Quorvex'], workspace);
    requireSuccess(result);
    assert.match(result.stdout, /zones\/b\/source/);
  });
  let directMcp = false;
  async function probeMcp(root, stage) {
    await withMcp(root, async (call) => {
      const note = await call('get_note', { id: 'zones/b/source' });
      assert.equal(note.path, 'zones/b/source', 'MCP could not fetch the fixture source note');
      if (stage === 'required') directMcp = true;
      await check('unknown-type-and-extension', stage, () => {
        assert.equal(note.type, 'Outside Taxonomy');
        assert.equal(note.frontmatter['x-vault-brain-canary'], 'preserved');
      });
      await check('reserved-and-support-files-excluded', stage, async () => {
        // An engine may surface index/log through other tools, but not in its concept set.
        const lookup = ['index', 'log', 'zones/b/index', 'zones/b/log', 'readme-not-a-concept'];
        const unexpected = [];
        for (const id of lookup) {
          const entry = await call('get_note', { id });
          if (entry.path === id) unexpected.push(id);
        }
        assert.deepEqual(unexpected, [], `Concept lookup returned: ${unexpected.join(', ')}`);
      });
      const outbound = new Set(note.outlinks ?? []);
      for (const [id, target] of [
        ['source-relative-link', 'zones/b/peer'],
        ['bundle-root-link', 'zones/b/root-target'],
        ['parent-relative-link', 'zones/shared/parent'],
        ['percent-encoded-link', 'zones/shared/name with space'],
        ['reference-style-link', 'zones/shared/reference'],
      ]) {
        await check(id, stage, () =>
          assert.ok(outbound.has(target), `Missing expected edge: ${target}`),
        );
      }
      await check('no-guessed-or-non-link-edges', stage, () => {
        const forbidden = [
          'zones/a/peer',
          'zones/a/root-target',
          'zones/shared/broken',
          'zones/shared/case',
          'zones/a/outside',
          'zones/shared/code-only',
        ];
        const unexpected = forbidden.filter((target) => outbound.has(target));
        assert.deepEqual(unexpected, [], `Unexpected edges: ${unexpected.join(', ')}`);
      });
    });
  }

  await check('manifest-free-okf-mcp', 'required', () => probeMcp(raw, 'required'));
  if (!directMcp) {
    // A Vault Brain-specific adapter exposes deeper failures but can never satisfy
    // the manifest-free gate. Neither this file nor its results imply an OKF import.
    await check('manifest-assisted-diagnostic-mcp', 'diagnostic', () =>
      probeMcp(adapted, 'diagnostic'),
    );
  }
  return imported &&
    directMcp &&
    checks.filter((c) => c.stage === 'required').every((c) => c.status === 'pass')
    ? 'pass'
    : 'fail';
}

let status;
try {
  status = await main();
} catch (error) {
  status = 'error';
  checks.push({ id: 'gate-setup', stage: 'control', status: 'fail', detail: String(error) });
} finally {
  if (workspace) await rm(workspace, { recursive: true, force: true });
}

process.stdout.write(
  JSON.stringify(
    { schemaVersion: 1, profile: 'okf-consumer-baseline', spec, status, checks },
    null,
    2,
  ) + '\n',
);
process.exitCode = { pass: 0, fail: 1, error: 2 }[status];
