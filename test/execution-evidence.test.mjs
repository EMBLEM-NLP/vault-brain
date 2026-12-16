import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';
import { ARTIFACTS, AuditBundle, makeRedactor, now, sha256 } from '../scripts/lib/execution-evidence.mjs';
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
async function completeFixture({ mcp = false, receipts = false, goldenPass = false } = {}) {
  const root = fixture(), bundle = new AuditBundle(path.join(root, 'audit'), path.join(root, 'vault'));
  const started = now();
  const index = await bundle.command('index', node('process.stdout.write("fixture index")'), { cwd: root });
  const query = await bundle.command('query', [...node('process.stdout.write("fixture result")'), 'fixture'], { cwd: root });
  const score = goldenPass ? 1 : 0;
  const report = { results: [{ query: 'fixture', k: 10, hit_ids: goldenPass ? ['example'] : [],
    recall_at_k: score, mrr: score }], mean_recall: score, mean_mrr: score };
  const okfReceipt = { status: 'fail', checks: [{ id: 'manifest-free-okf-mcp', stage: 'required', status: 'fail' }] };
  const emit = (value) => 'process.stdout.write(' + JSON.stringify(JSON.stringify(value)) + ')';
  const evaluation = await bundle.command('eval', node(emit(receipts ? report : {})), { cwd: root });
  const okf = await bundle.command('okf', node(emit(receipts ? okfReceipt : {}) + ';process.exitCode=1'), { cwd: root });
  if (mcp) {
    // Synthetic SDK-boundary trace; not an actual MCP execution.
    const op = bundle.begin('mcp', node(''), root);
    const search = [{ id: 'example', title: 'Example' }];
    const note = { id: 'example', body: 'fixture body' };
    for (const [id, name, args, payload] of [
      ['m1', 'search_with_context', { query: 'fixture', k: 10 }, search],
      ['m2', 'get_note', { id: 'example' }, note],
    ]) {
      bundle.event('mcp-call-trace.jsonl', { event: 'request', id, command_id: op.id, query_id: 'q1',
        timestamp: now(), request: { name, arguments: args } });
      bundle.event('mcp-call-trace.jsonl', { event: 'response', id, command_id: op.id, timestamp: now(),
        response: { content: [{ type: 'text', text: JSON.stringify(payload) }] } });
    }
    bundle.event('retrieval-results.jsonl', { query_id: 'q1', channel: 'mcp', command_id: op.id,
      call_id: 'm1', classification: 'EXECUTED', outcome: 'returned', results: search });
    bundle.event('retrieval-results.jsonl', { query_id: 'q1', channel: 'mcp-note', command_id: op.id,
      call_id: 'm2', classification: 'EXECUTED', outcome: 'returned', result: note });
    bundle.event('mcp-call-trace.jsonl', { event: 'request', id: 'm3', command_id: op.id,
      timestamp: now(), request: { name: 'list_vaults', arguments: {} } });
    bundle.event('mcp-call-trace.jsonl', { event: 'response', id: 'm3', command_id: op.id, timestamp: now(),
      response: { content: [{ type: 'text', text: JSON.stringify([{ root: path.join(root, 'vault'), notes: 1 }]) }] } });
    bundle.finish(op, { classification: 'EXECUTED', outcome: 'succeeded', execution_observed: true,
      exit_code: null, exit_code_observed: false,
      stdout: bundle.stream('stdout.log', ''), stderr: bundle.stream('stderr.log', '') });
  } else bundle.blocked('mcp', node(''), root, 'Synthetic verifier fixture does not start an MCP server');
  bundle.json('environment.json', { fixture: true });
  const input = { path: 'Example.md', bytes: 12, sha256: 'a'.repeat(64) };
  bundle.json('indexed-documents.json', { command_id: index.id, classification: 'EXECUTED', outcome: 'succeeded',
    documents: [{ id: 'example', path: 'Example', file: input.path, bytes: input.bytes, sha256: input.sha256 }],
    document_count: 1, links: [{ source_id: 'example', target_id: 'Example' }], link_count: 1, input_files: [input] });
  bundle.json('test-results.json', receipts
    ? { command_id: evaluation.id, classification: goldenPass ? 'EXECUTED' : 'FAILED',
      outcome: goldenPass ? 'passed' : 'failed', report }
    : { command_id: evaluation.id, classification: 'FAILED', outcome: 'receipt_invalid' });
  bundle.json('okf-conformance.json', receipts
    ? { command_id: okf.id, classification: 'FAILED', outcome: 'fail', exit_code: 1, receipt: okfReceipt }
    : { command_id: okf.id, classification: 'FAILED', outcome: 'receipt_invalid' });
  bundle.event('retrieval-queries.jsonl', { id: 'q1', query: 'fixture', expected_ids: ['example'] });
  bundle.event('retrieval-results.jsonl', { query_id: 'q1', channel: 'cli', command_id: query.id,
    classification: query.classification, outcome: query.outcome, stdout: query.stdout, stderr: query.stderr });
  const manifest = { run_id: randomUUID(), fixture: true, started_at: started, finished_at: now(), evidence_complete: true,
    classification: 'FAILED', queries: { count: 1 }, vault: path.join(root, 'vault'),
    input_inventory_sha256: sha256(JSON.stringify([input])), source_inputs_unchanged: true };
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

test('runner inventories hidden Markdown notes and ordinary vault directories', () => {
  const root = fixture(), vault = path.join(root, 'vault');
  const sampleManifest = new URL('../examples/sample-vault/.brain/manifest.yaml', import.meta.url);
  mkdirSync(path.join(vault, '.brain'));
  writeFileSync(path.join(vault, '.brain', 'manifest.yaml'), readFileSync(sampleManifest));
  writeFileSync(path.join(vault, '.reference.md'), '# Inventorysentinel\n');
  mkdirSync(path.join(vault, '.ignored'));
  writeFileSync(path.join(vault, '.ignored', 'Ignored.md'), '# Ignored\n');
  mkdirSync(path.join(vault, 'dist'));
  writeFileSync(path.join(vault, 'dist', 'Reference.md'), '# Distribution reference\n');

  const queries = path.join(root, 'queries.json');
  writeFileSync(queries, JSON.stringify([{ query: 'inventorysentinel', expected_ids: ['.reference'] }]));
  const out = path.join(root, 'audit');
  const entry = fileURLToPath(new URL('../scripts/execution-audit.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [entry, '--vault', vault, '--out', out, '--queries', queries], {
    encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(run.status, 0, run.stderr);
  const index = JSON.parse(readFileSync(path.join(out, 'indexed-documents.json'), 'utf8'));
  assert.equal(index.outcome, 'succeeded');
  assert.deepEqual(index.documents.map(({ file }) => file), ['.reference.md', 'dist/Reference.md']);
  const result = verifyBundle(out, { requireSuccess: ['index', 'query', 'mcp', 'eval', 'okf'] });
  assert.equal(result.cli_golden_outcome, 'passed');
  assert.equal(result.execution_classification, 'EXECUTED');
});

test('standalone OKF evidence inventories typed README concepts and bundle assets', () => {
  const root = fixture(), vault = path.join(root, 'vault');
  writeFileSync(path.join(vault, 'README.md'), '---\ntype: Tutorial\n---\n# Reviewsentinel\n');
  writeFileSync(path.join(vault, 'index.md'), '# Bundle index\n\n- [Tutorial](README.md) - Tutorial concept.\n');
  writeFileSync(path.join(vault, 'cues.vtt'), 'WEBVTT\n');
  writeFileSync(path.join(vault, '.local.md'), '---\ntype: Note\n---\n# Hidden\n');
  const queries = path.join(root, 'queries.json');
  writeFileSync(queries, JSON.stringify([{ query: 'reviewsentinel', expected_ids: ['README'] }]));
  const out = path.join(root, 'audit');
  const entry = fileURLToPath(new URL('../scripts/execution-audit.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [entry, '--vault', vault, '--out', out, '--queries', queries], {
    encoding: 'utf8', timeout: 30_000,
  });
  assert.equal(run.status, 0, run.stderr);
  const index = JSON.parse(readFileSync(path.join(out, 'indexed-documents.json'), 'utf8'));
  assert.deepEqual(index.documents.map(({ file }) => file), ['README.md']);
  assert.deepEqual(index.input_files.map(({ path }) => path).sort(), ['README.md', 'cues.vtt', 'index.md']);
  assert.equal(verifyBundle(out, { requireSuccess: ['index', 'query', 'mcp', 'eval', 'okf'] }).status, 'pass');
});

test('zero-exit index cannot pass required-success after failed reconciliation', async () => {
  const { bundle, manifest } = await completeFixture();
  assert.equal(verifyBundle(bundle.dir, { requireSuccess: ['index'] }).status, 'pass');
  const receipt = JSON.parse(readFileSync(path.join(bundle.dir, 'indexed-documents.json'), 'utf8'));
  bundle.json('indexed-documents.json', { command_id: receipt.command_id,
    classification: 'FAILED', outcome: 'reconciliation_failed', error: 'fixture mismatch' });
  bundle.seal(manifest);
  assert.equal(verifyBundle(bundle.dir).status, 'pass', 'failed receipts remain inspectable');
  assert.throws(() => verifyBundle(bundle.dir, { requireSuccess: ['index'] }), /reconciliation did not succeed/);
});

test('resealed inconsistent indexed inventories are rejected', async () => {
  const { bundle, manifest } = await completeFixture();
  const original = readFileSync(path.join(bundle.dir, 'indexed-documents.json'), 'utf8');
  for (const [mutate, message] of [
    [(r) => { r.document_count++; }, /count mismatch/],
    [(r) => { r.links.push(r.links[0]); r.link_count++; }, /Duplicate indexed link/],
    [(r) => { r.documents.push(r.documents[0]); r.document_count++; }, /Duplicate indexed note ID/],
    [(r) => { r.documents.push({ ...r.documents[0], id: 'another' }); r.document_count++; }, /Duplicate indexed note path/],
    [(r) => { r.documents[0].path = 'Other'; }, /path\/file mismatch/],
    [(r) => { r.documents[0].sha256 = 'b'.repeat(64); }, /matching hashed input/],
    [(r) => { r.links[0].source_id = 'missing'; }, /Invalid indexed link/],
    [(r) => { r.input_files.push(r.input_files[0]); }, /Duplicate input path/],
  ]) {
    const receipt = JSON.parse(original); mutate(receipt);
    bundle.json('indexed-documents.json', receipt); bundle.seal(manifest);
    assert.throws(() => verifyBundle(bundle.dir), message);
  }
});

test('captured MCP ranking is separate from the CLI golden evaluation', async () => {
  const { bundle } = await completeFixture({ mcp: true, receipts: true });
  const result = verifyBundle(bundle.dir, { requireSuccess: ['index', 'query', 'mcp'] });
  assert.equal(result.cli_golden_outcome, 'failed');
  assert.equal(result.mcp_golden.complete, true);
  assert.equal(result.mcp_golden.mean_recall_at_k, 1);
  assert.equal(result.mcp_golden.mean_mrr, 1);
  assert.equal(result.results_independently_verified, false);
  assert.throws(() => verifyBundle(bundle.dir, { requireSuccess: ['eval'] }), /Golden expectations did not pass/);
});

test('resealed missing/error-only/failed MCP responses cannot support a retrieval claim', async () => {
  const { bundle, manifest } = await completeFixture({ mcp: true });
  const file = path.join(bundle.dir, 'mcp-call-trace.jsonl');
  const original = readFileSync(file, 'utf8');
  for (const [mutate, message] of [
    [(r) => { delete r.response; }, /Missing or invalid MCP response body/],
    [(r) => { r.event = 'error'; delete r.response; r.error = 'fixture error'; }, /no successful response/],
    [(r) => { r.response.isError = true; }, /no successful response/],
    [(r) => { r.response.content = []; }, /Missing MCP JSON response text/],
    [(r) => { r.response.content[0].text = JSON.stringify([{ id: 'different' }]); }, /payload differs/],
  ]) {
    const rows = original.trimEnd().split('\n').map(JSON.parse);
    mutate(rows.find((r) => r.event === 'response' && r.id === 'm1'));
    writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    bundle.seal(manifest); assert.throws(() => verifyBundle(bundle.dir), message);
  }
});

test('resealed channel, command and note payload mismatches are rejected', async () => {
  const { bundle, manifest } = await completeFixture({ mcp: true });
  const file = path.join(bundle.dir, 'retrieval-results.jsonl');
  const original = readFileSync(file, 'utf8');
  for (const [mutate, message] of [
    [(r) => { r.find((x) => x.channel === 'mcp').channel = 'unknown'; }, /Unknown retrieval channel/],
    [(r) => { r.find((x) => x.channel === 'cli').command_id = r.find((x) => x.channel === 'mcp').command_id; }, /wrong command kind/],
    [(r) => { r.find((x) => x.channel === 'mcp').results[0].title = 'changed'; }, /payload differs/],
    [(r) => { r.find((x) => x.channel === 'mcp-note').result.body = 'changed'; }, /note payload differs/],
    [(r) => { r.splice(r.findIndex((x) => x.channel === 'mcp-note'), 1); }, /Missing top-note MCP receipt/],
  ]) {
    const rows = original.trimEnd().split('\n').map(JSON.parse); mutate(rows);
    writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    bundle.seal(manifest); assert.throws(() => verifyBundle(bundle.dir), message);
  }
});

test('zero-exit evaluation cannot pass by changing only the resealed report or outcome', async () => {
  const { bundle, manifest } = await completeFixture({ receipts: true });
  assert.equal(verifyBundle(bundle.dir).cli_golden_outcome, 'failed');
  const file = path.join(bundle.dir, 'test-results.json');
  const original = JSON.parse(readFileSync(file, 'utf8'));
  bundle.json('test-results.json', { ...original, classification: 'EXECUTED', outcome: 'passed' }); bundle.seal(manifest);
  assert.throws(() => verifyBundle(bundle.dir, { requireSuccess: ['eval'] }), /Golden outcome differs/);
  bundle.json('test-results.json', { ...original, classification: 'EXECUTED',
    report: { ...original.report, mean_recall: 1 }, outcome: 'passed' });
  bundle.seal(manifest); assert.throws(() => verifyBundle(bundle.dir), /Evaluation report differs from captured stdout/);
  bundle.json('test-results.json', { command_id: original.command_id, classification: 'EXECUTED', outcome: 'passed' });
  bundle.seal(manifest); assert.throws(() => verifyBundle(bundle.dir), /Golden pass missing captured report/);
});

test('captured golden report with valid hits passes while OKF failure remains failed', async () => {
  const { bundle } = await completeFixture({ receipts: true, goldenPass: true });
  const result = verifyBundle(bundle.dir, { requireSuccess: ['eval'] });
  assert.equal(result.cli_golden_outcome, 'passed');
  assert.equal(result.execution_classification, 'FAILED');
  assert.throws(() => verifyBundle(bundle.dir, { requireSuccess: ['okf'] }), /did not succeed/);
});

test('resealed OKF wrapper cannot replace captured checks or outcome', async () => {
  const { bundle, manifest } = await completeFixture({ receipts: true });
  const original = JSON.parse(readFileSync(path.join(bundle.dir, 'okf-conformance.json'), 'utf8'));
  bundle.json('okf-conformance.json', { ...original, receipt: { ...original.receipt,
    checks: [{ ...original.receipt.checks[0], status: 'pass' }] } });
  bundle.seal(manifest); assert.throws(() => verifyBundle(bundle.dir), /OKF receipt differs from captured stdout/);
  bundle.json('okf-conformance.json', { ...original, classification: 'EXECUTED', outcome: 'pass' });
  bundle.seal(manifest); assert.throws(() => verifyBundle(bundle.dir), /OKF wrapper outcome differs/);
});

test('check classifications agree with the recorded outcomes', async () => {
  const { bundle, manifest } = await completeFixture({ receipts: true });
  for (const [name, contradictoryClassification] of [
    ['indexed-documents.json', 'FAILED'],
    ['test-results.json', 'EXECUTED'],
    ['okf-conformance.json', 'EXECUTED'],
  ]) {
    const receipt = JSON.parse(readFileSync(path.join(bundle.dir, name), 'utf8'));
    bundle.json(name, { ...receipt, classification: contradictoryClassification });
    bundle.seal(manifest);
    assert.throws(() => verifyBundle(bundle.dir), /Check classification differs from outcome/);
    bundle.json(name, receipt);
    bundle.seal(manifest);
  }
});

test('resealed inventory digest and absent input stability fail the index gate', async () => {
  const { bundle, manifest } = await completeFixture();
  bundle.seal({ ...manifest, input_inventory_sha256: 'f'.repeat(64) });
  assert.throws(() => verifyBundle(bundle.dir), /Input inventory digest differs/);
  const changed = { ...manifest }; delete changed.source_inputs_unchanged;
  bundle.seal(changed);
  assert.throws(() => verifyBundle(bundle.dir, { requireSuccess: ['index'] }), /Source input stability not established/);
});

test('successful MCP requires an actual response identifying the indexed vault', async () => {
  const { bundle, manifest } = await completeFixture({ mcp: true });
  const file = path.join(bundle.dir, 'mcp-call-trace.jsonl');
  const original = readFileSync(file, 'utf8').trimEnd().split('\n').map(JSON.parse);
  const sealTrace = (rows) => { writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); bundle.seal(manifest); };
  sealTrace(original.filter((r) => r.id !== 'm3'));
  assert.throws(() => verifyBundle(bundle.dir, { requireSuccess: ['mcp'] }), /served-vault identity response/);
  const changed = JSON.parse(JSON.stringify(original));
  changed.find((r) => r.id === 'm3' && r.event === 'response').response.content[0].text = JSON.stringify([{ root: '/other-vault', notes: 1 }]);
  sealTrace(changed);
  assert.throws(() => verifyBundle(bundle.dir), /Served vault identity or note count differs/);
});

test('run summary cannot reclassify captured failed operations as success', async () => {
  const { bundle, manifest } = await completeFixture({ receipts: true, goldenPass: true });
  bundle.seal({ ...manifest, classification: 'EXECUTED' });
  assert.throws(() => verifyBundle(bundle.dir), /Successful run summary contradicts/);
});
