import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';
import { ARTIFACTS, AuditBundle, makeRedactor, now } from '../scripts/lib/execution-evidence.mjs';
import { verifyBundle } from '../scripts/verify-execution-audit.mjs';

const roots = [];
const fixture = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'execution-evidence-test-'));
  roots.push(root); mkdirSync(path.join(root, 'vault'));
  return root;
};
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const node = (code) => [process.execPath, '-e', code];
const events = (bundle) => readFileSync(path.join(bundle.dir, 'commands.jsonl'), 'utf8').trimEnd().split('\n').map(JSON.parse);

test('failed child execution retains actual exit code, stderr and command linkage', async () => {
  const root = fixture(), bundle = new AuditBundle(path.join(root, 'audit'), path.join(root, 'vault'));
  const result = await bundle.command('probe', node('process.stdout.write("started");process.stderr.write("deliberate failure");process.exitCode=7'), { cwd: root });
  assert.equal(result.classification, 'FAILED'); assert.equal(result.execution_observed, true);
  assert.equal(result.exit_code, 7); assert.equal(result.outcome, 'failed');
  assert.equal(readFileSync(path.join(bundle.dir, 'stderr.log'), 'utf8'), 'deliberate failure');
  assert.equal(events(bundle)[0].id, events(bundle)[1].id);
});

test('missing executable is blocked and timeout is a captured failure', async () => {
  const root = fixture(), bundle = new AuditBundle(path.join(root, 'audit'), path.join(root, 'vault'));
  const missing = await bundle.command('missing', [path.join(root, 'does-not-exist')], { cwd: root });
  assert.equal(missing.classification, 'BLOCKED'); assert.equal(missing.execution_observed, false);
  assert.match(missing.error, /ENOENT/);
  const timeout = await bundle.command('timeout', node('setTimeout(()=>{},10000)'), { cwd: root, timeoutMs: 100 });
  assert.equal(timeout.classification, 'FAILED'); assert.equal(timeout.timed_out, true);
  assert.notEqual(timeout.exit_code, 0); assert.ok(timeout.signal);
});

test('split secrets are redacted before any command output or argv is persisted', async () => {
  const root = fixture(), secret = 'audit-secret-value-314159265';
  const bundle = new AuditBundle(path.join(root, 'audit'), path.join(root, 'vault'), { secrets: [secret] });
  await bundle.command('secret', node(`process.stdout.write('${secret.slice(0, 11)}');setTimeout(()=>process.stdout.write('${secret.slice(11)}'),20)`), { cwd: root });
  const stdout = readFileSync(path.join(bundle.dir, 'stdout.log'), 'utf8');
  assert.equal(stdout, '[REDACTED]');
  bundle.json('environment.json', { nested: { password: secret }, text: `Authorization: Bearer ${secret}` });
  assert.ok(!readFileSync(path.join(bundle.dir, 'environment.json'), 'utf8').includes(secret));
  assert.deepEqual(makeRedactor()(['--token', 'arbitrary-value']), ['--token', '[REDACTED]']);
});

test('output-limit truncation withholds a partial known secret in full', async () => {
  const root = fixture(), secret = 'S'.repeat(6000);
  const bundle = new AuditBundle(path.join(root, 'audit'), path.join(root, 'vault'), { secrets: [secret] });
  const result = await bundle.command('overflow', node("const secret='S'.repeat(6000);process.stdout.write(secret.slice(0,3000));setTimeout(()=>process.stdout.write(secret.slice(3000)),50)"), { cwd: root, maxBytes: 4000 });
  assert.equal(result.output_truncated, true); assert.equal(result.classification, 'FAILED');
  assert.equal(result.stdout.withheld, true); assert.equal(result.stdout.original_bytes, 6000);
  assert.ok(!readFileSync(path.join(bundle.dir, 'stdout.log'), 'utf8').includes('SSSS'));
});

test('output cannot overwrite existing evidence or live inside the indexed vault', () => {
  const root = fixture(), vault = path.join(root, 'vault');
  assert.throws(() => new AuditBundle(path.join(vault, 'audit'), vault), /outside the vault/);
  const out = path.join(root, 'audit'); new AuditBundle(out, vault);
  assert.throws(() => new AuditBundle(out, vault), /must be new/);
});

// Synthetic command receipts exercise the verifier without claiming an engine audit.
async function completeFixture() {
  const root = fixture(), bundle = new AuditBundle(path.join(root, 'audit'), path.join(root, 'vault'));
  const started = now();
  const index = await bundle.command('index', node('process.stdout.write("fixture index")'), { cwd: root });
  const query = await bundle.command('query', node('process.stdout.write("fixture result")'), { cwd: root });
  const evaluation = await bundle.command('eval', node('process.stdout.write("{}")'), { cwd: root });
  const okf = await bundle.command('okf', node('process.stdout.write("{}");process.exitCode=1'), { cwd: root });
  bundle.blocked('mcp', node(''), root, 'Synthetic verifier fixture does not start an MCP server');
  bundle.json('environment.json', { fixture: true });
  bundle.json('indexed-documents.json', { command_id: index.id, outcome: 'fixture_only' });
  bundle.json('test-results.json', { command_id: evaluation.id, outcome: 'fixture_only' });
  bundle.json('okf-conformance.json', { command_id: okf.id, outcome: 'fixture_only' });
  bundle.event('retrieval-queries.jsonl', { id: 'q1', query: 'fixture', expected_ids: ['example'] });
  bundle.event('retrieval-results.jsonl', { query_id: 'q1', channel: 'cli', command_id: query.id });
  const manifest = { run_id: randomUUID(), fixture: true, started_at: started, finished_at: now(), evidence_complete: true,
    classification: 'FAILED', queries: { count: 1 } };
  bundle.seal(manifest);
  return { root, bundle, manifest };
}

test('integrity can pass while captured execution is failed; required-success gate still fails', async () => {
  const { bundle } = await completeFixture();
  const result = verifyBundle(bundle.dir);
  assert.equal(result.status, 'pass'); assert.equal(result.execution_classification, 'FAILED');
  assert.equal(result.results_independently_verified, false);
  assert.throws(() => verifyBundle(bundle.dir, { requireSuccess: ['okf'] }), /did not succeed/);
  assert.throws(() => verifyBundle(bundle.dir, { requireSuccess: ['eval'] }), /Golden expectations did not pass/);
});

test('tampered bytes and missing artifacts fail verification', async () => {
  const { bundle } = await completeFixture();
  writeFileSync(path.join(bundle.dir, 'stdout.log'), 'changed');
  assert.throws(() => verifyBundle(bundle.dir), /Checksum mismatch/);
  rmSync(path.join(bundle.dir, 'stderr.log'));
  assert.throws(() => verifyBundle(bundle.dir), /Missing or unexpected/);
});

test('resealed receipts still fail if command linkage is missing', async () => {
  const { bundle, manifest } = await completeFixture();
  bundle.json('okf-conformance.json', { command_id: 'invented-command', outcome: 'fixture_only' });
  bundle.seal(manifest);
  assert.throws(() => verifyBundle(bundle.dir), /Missing command link/);
});

test('resealed success claims cannot conceal nonzero exits', async () => {
  const { bundle, manifest } = await completeFixture();
  const log = events(bundle);
  log.find((entry) => entry.event === 'result' && entry.kind === 'index').exit_code = 12;
  writeFileSync(path.join(bundle.dir, 'commands.jsonl'), log.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
  bundle.seal(manifest);
  assert.throws(() => verifyBundle(bundle.dir), /Success contradicts exit code/);
});

test('checksum traversal and symlink artifacts are rejected', async () => {
  const { root, bundle, manifest } = await completeFixture();
  writeFileSync(path.join(bundle.dir, 'SHA256SUMS'), `${'0'.repeat(64)}  ../outside\n`);
  assert.throws(() => verifyBundle(bundle.dir), /unsafe path/);
  bundle.seal(manifest);
  const external = path.join(root, 'external'); writeFileSync(external, '{}\n');
  rmSync(path.join(bundle.dir, 'environment.json')); symlinkSync(external, path.join(bundle.dir, 'environment.json'));
  assert.throws(() => verifyBundle(bundle.dir), /regular file/);
});

test('runner blocks a symlinked index directory before writing through it', () => {
  const root = fixture(), vault = path.join(root, 'vault'), outside = path.join(root, 'outside');
  mkdirSync(outside); symlinkSync(outside, path.join(vault, '.brain'));
  const query = path.join(root, 'queries.json'); writeFileSync(query, JSON.stringify([{ query: 'example', expected_ids: ['example'] }]));
  const out = path.join(root, 'audit'), entry = fileURLToPath(new URL('../scripts/execution-audit.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [entry, '--vault', vault, '--out', out, '--queries', query], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(run.status, 2, run.stderr);
  const manifest = JSON.parse(readFileSync(path.join(out, 'run-manifest.json'), 'utf8'));
  assert.match(manifest.fatal_error, /must not be a symlink/);
  assert.equal(manifest.evidence_complete, false);
  assert.equal(ARTIFACTS.every((name) => readFileSync(path.join(out, name)) !== undefined), true);
});
