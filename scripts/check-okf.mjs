import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { validateFixture } from './check-tldw-fixture.mjs';

const spec = {
  version: '0.3',
  revision: '527e81aff55992be21507e97004286789126f88c',
  url: 'https://github.com/open-knowledge-format/open-knowledge-format/blob/527e81aff55992be21507e97004286789126f88c/SPEC.md',
};
const checks = [];
const repo = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const timeout = 10_000;
let workspace;
let launch;
let candidate;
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
  const result = spawnSync(process.execPath, [...launch, ...args], {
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
    args: [...launch, 'serve', root],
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
    const { tools } = await client.listTools();
    assert.ok(tools.some(({ name }) => name === 'get_note'));
    assert.ok(tools.every(({ name }) => name !== 'write_note'));
    return await consume(async (name, args, errorCode) => {
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout });
      assert.equal(Boolean(result.isError), Boolean(errorCode), `${name} error flag`);
      const raw = result.content?.find((item) => item.type === 'text')?.text;
      assert.ok(raw, `${name} tool returned no text payload`);
      const response = JSON.parse(raw);
      if (errorCode) assert.equal(response.code, errorCode);
      return response;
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
    [
      'x-vault-brain-canary: preserved',
      'tags: "red, blue"',
      'generated: { by: "process:builder", at: 2026-12-14 }',
      'verified:',
      '  - { by: "human:old-review", at: "2026-12-13T23:59:59Z" }',
      '  - { by: "process:proof", at: "2026-12-14T00:00:00Z" }',
      'stale_after: bad timestamp',
      'status: library-staging',
      'sources: { resource: ../shared/provenance.md, x-vault-trail: keep }',
      'computation: /zones/shared/query.md',
      'attester: { resource: ../../../outside.md }',
      '',
    ].join('\n'),
  ),
  'zones/shared/provenance.md': concept('Provenance', 'Source linked from a path field.'),
  'zones/shared/query.md': concept('Query', 'Bundle-root path field target.'),
  'readme-not-a-concept.md': '# Supplemental file without type or frontmatter\n',
};

async function main() {
  const args = process.argv.slice(2);
  assert.ok(args.length === 0 || (args.length === 2 && args[0] === '--cli'),
    'usage: check-okf.mjs [--cli <installed-cli.js>]');
  const entry = args.length ? path.resolve(args[1]) : path.join(repo, 'src', 'cli.ts');
  launch = args.length ? [entry] : ['--import', require.resolve('tsx'), entry];
  candidate = {
    mode: args.length ? 'installed' : 'source',
    cliSha256: createHash('sha256').update(await readFile(entry)).digest('hex'),
    node: process.version,
    platform: process.platform,
    ...(process.env.GITHUB_SHA && { revision: process.env.GITHUB_SHA }),
  };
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
        for (const id of lookup) await call('get_note', { id }, 'NOTE_NOT_FOUND');
      });
      await check('metadata-unknowns-trust-and-staleness', stage, () => {
        assert.deepEqual(note.tags, ['red, blue']);
        assert.equal(note.frontmatter.sources['x-vault-trail'], 'keep');
        assert.deepEqual(note.okf, {
          trustTier: 'machine-confirmed', status: 'library-staging', freshness: 'malformed',
        });
        assert.ok(!('attested' in note.okf));
      });
      await check('path-fields', stage, () => {
        assert.deepEqual(note.relations, [
          { kind: 'sources', to: 'zones/shared/provenance' },
          { kind: 'computation', to: 'zones/shared/query' },
        ]);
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
  await check('no-index-and-symlink-containment', 'required', async () => {
    const minimal = path.join(workspace, 'without-index');
    await fixture(minimal, {
      'README.md': concept('A recognized concept', 'Minimal bundle.',
        'verified: { by: "human:review", at: 2026-12-14 }\nstale_after: 2000-01-01\n'),
      'no-metadata.md': concept('Another concept', 'No trust or lifecycle metadata.'),
    });
    if (process.platform !== 'win32') {
      const outside = path.join(workspace, 'outside.md');
      await writeFile(outside, concept('Outside', 'A local file outside the bundle.'));
      await symlink(outside, path.join(minimal, 'symlink.md'));
    }
    await withMcp(minimal, async (call) => {
      const note = await call('get_note', { id: 'README' });
      assert.deepEqual(note.okf, { trustTier: 'human-reviewed', status: 'stable', freshness: 'stale' });
      const bare = await call('get_note', { id: 'no-metadata' });
      assert.deepEqual(bare.okf, { trustTier: 'unverified', status: 'stable', freshness: 'unspecified' });
      await call('get_note', { id: 'symlink' }, 'NOTE_NOT_FOUND');
    });
  });

  await check('cli-queries-the-current-okf-concepts', 'required', async () => {
    const mutable = path.join(workspace, 'edited-bundle');
    await fixture(mutable, {
      'retiring.md': concept('Retiring', 'retiredcanary'),
      'current.md': concept('Current', 'oldcanary'),
    });
    requireSuccess(run(['index', mutable], workspace));
    const before = run(['query', mutable, 'retiredcanary'], workspace);
    requireSuccess(before);
    assert.match(before.stdout, /retiring/);
    await rm(path.join(mutable, 'retiring.md'));
    await fixture(mutable, {
      'index.md': '# Bundle index\n\n- [Current](current.md) - Include retiredcanary in the catalogue.\n',
      'current.md': concept('Current', 'newcanary'),
    });
    for (const query of ['retiredcanary', 'oldcanary']) {
      const result = run(['query', mutable, query], workspace);
      requireSuccess(result);
      assert.match(result.stdout, /0 result\(s\)/);
    }
    const after = run(['query', mutable, 'newcanary'], workspace);
    requireSuccess(after);
    assert.match(after.stdout, /current/);
  });

  let downstream;
  await check('tldw-fixture-producer', 'producer', async () => {
    downstream = await validateFixture();
    assert.equal(downstream.manifest.specRevision, spec.revision);
  });
  await check('tldw-fixture-consumer', 'required', async () => {
    assert.ok(downstream, 'Fixture producer validation failed');
    const bundle = path.join(workspace, 'tldw');
    const { expected } = downstream.manifest;
    await cp(downstream.root, bundle, { recursive: true });
    const index = run(['index', bundle], workspace);
    requireSuccess(index);
    assert.ok(index.stdout.includes('Indexed ' + expected.conceptCount + ' notes'));
    const query = run(['query', bundle, expected.search], workspace);
    requireSuccess(query);
    assert.ok(query.stdout.includes(expected.guidePath));
    await withMcp(bundle, async (call) => {
      const hits = await call('search_sections', { query: expected.search, k: 3 });
      assert.equal(hits[0]?.id, expected.citation);
      const citation = await call('get_note', { id: hits[0].id });
      assert.equal(citation.heading, expected.heading);
      assert.ok(citation.body.includes(expected.text));
      const guide = await call('get_note', { id: expected.guideId });
      assert.deepEqual(guide.outlinks, expected.outlinks);
      const repeated = guide.sections.filter((section) => section.heading === 'Review result');
      assert.deepEqual(repeated.map((section) => section.anchor), expected.ambiguous);
      const bodies = await Promise.all(repeated.map(({ anchor }) =>
        call('get_note', { id: expected.guideId + '#' + anchor }),
      ));
      assert.notEqual(bodies[0].body, bodies[1].body);
      await call('get_note', { id: expected.guideId + '#' + expected.missing }, 'ANCHOR_NOT_FOUND');
    });
  });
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
    { schemaVersion: 1, profile: 'okf-consumer-release-gate', spec, candidate, status, checks },
    null,
    2,
  ) + '\n',
);
process.exitCode = { pass: 0, fail: 1, error: 2 }[status];
