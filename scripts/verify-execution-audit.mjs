#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { ARTIFACTS, artifactPath } from './lib/execution-evidence.mjs';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const timestamp = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT.*Z$/.test(value) && Number.isFinite(Date.parse(value));

/** Separate post-run verification of byte integrity and receipt linkage, not authenticity. */
export function verifyBundle(directory, { requireSuccess = [] } = {}) {
  const dir = path.resolve(directory);
  assert.ok(lstatSync(dir).isDirectory() && !lstatSync(dir).isSymbolicLink(), 'Bundle must be a real directory');
  const files = [...ARTIFACTS, 'SHA256SUMS'].sort();
  assert.deepEqual(readdirSync(dir).sort(), files, 'Missing or unexpected bundle artifact');
  const read = (name) => readFileSync(artifactPath(dir, name));
  const json = (name) => JSON.parse(read(name).toString('utf8'));
  const jsonl = (name) => {
    const text = read(name).toString('utf8');
    return text ? text.trimEnd().split('\n').map((line) => JSON.parse(line)) : [];
  };
  const listed = new Map();
  for (const line of read('SHA256SUMS').toString('utf8').trimEnd().split('\n')) {
    const match = /^([a-f0-9]{64}) {2}([A-Za-z0-9][A-Za-z0-9.-]*)$/.exec(line);
    assert.ok(match, 'Invalid checksum entry or unsafe path');
    const [, hash, name] = match;
    assert.ok(name !== 'SHA256SUMS' && !listed.has(name), 'Duplicate or self-referential checksum');
    listed.set(name, hash);
    assert.equal(digest(read(name)), hash, `Checksum mismatch: ${name}`);
  }
  assert.deepEqual([...listed.keys()].sort(), [...ARTIFACTS].sort(), 'Incomplete checksum coverage');
  const manifest = json('run-manifest.json');
  assert.equal(manifest.schema_version, 1, 'Unsupported bundle schema');
  assert.ok(typeof manifest.run_id === 'string' && /^[a-f0-9-]{36}$/.test(manifest.run_id), 'Unique run ID missing');
  assert.deepEqual([...manifest.artifacts].sort(), files, 'Manifest artifact inventory differs');
  assert.equal(manifest.evidence_complete, true, 'Evidence capture is incomplete; inspect fatal_error');
  assert.ok(timestamp(manifest.started_at) && timestamp(manifest.finished_at), 'Run timestamps missing');
  assert.ok(['EXECUTED', 'FAILED', 'BLOCKED'].includes(manifest.classification), 'Runner must not self-claim independent verification');
  const requests = new Map(), results = new Map();
  for (const entry of jsonl('commands.jsonl')) {
    assert.ok(entry.id && Array.isArray(entry.argv) && entry.argv.length && entry.argv.every((arg) => typeof arg === 'string'), 'Command argv missing');
    assert.ok(path.isAbsolute(entry.cwd) && timestamp(entry.requested_at), 'Command cwd/timestamp missing');
    if (entry.event === 'request') {
      assert.ok(!requests.has(entry.id), 'Duplicate command request'); requests.set(entry.id, entry);
    } else {
      assert.equal(entry.event, 'result', 'Unknown command event');
      assert.ok(requests.has(entry.id) && !results.has(entry.id), 'Orphan or duplicate command result');
      assert.deepEqual(entry.argv, requests.get(entry.id).argv, 'Command argv changed');
      assert.equal(entry.kind, requests.get(entry.id).kind, 'Command kind changed');
      assert.equal(entry.cwd, requests.get(entry.id).cwd, 'Command cwd changed');
      assert.equal(entry.requested_at, requests.get(entry.id).requested_at, 'Command request timestamp changed');
      assert.ok(timestamp(entry.finished_at) && entry.finished_at >= entry.requested_at, 'Command finish timestamp invalid');
      assert.ok(['EXECUTED', 'FAILED', 'BLOCKED'].includes(entry.classification), 'Invalid terminal classification');
      if (entry.outcome === 'succeeded') assert.equal(entry.classification, 'EXECUTED', 'Successful outcome contradicts classification');
      if (entry.classification === 'EXECUTED') {
        assert.equal(entry.execution_observed, true, 'Success without observed execution');
        assert.equal(entry.outcome, 'succeeded', 'Success contradicts outcome');
        if (entry.kind !== 'mcp') assert.equal(entry.exit_code, 0, 'Success contradicts exit code');
      }
      if (entry.execution_observed && entry.kind !== 'mcp') assert.ok(Number.isInteger(entry.exit_code) || entry.signal, 'Observed exit or termination signal missing');
      if (entry.kind === 'mcp') assert.ok(entry.exit_code === null && entry.exit_code_observed === false || entry.classification === 'BLOCKED', 'MCP exit-code provenance missing');
      if (entry.classification === 'BLOCKED') assert.ok(entry.reason || entry.error, 'Blocked operation needs a reason');
      results.set(entry.id, entry);
    }
  }
  assert.ok(results.size > 0 && requests.size === results.size, 'Unfinished or absent commands');
  assert.deepEqual(manifest.operations, [...results.values()].map(({ id, kind, classification, outcome }) => ({ id, kind, classification, outcome })), 'Run summary differs from command receipts');
  for (const stream of ['stdout', 'stderr']) {
    const bytes = read(`${stream}.log`), spans = [];
    for (const result of results.values()) {
      const span = result[stream];
      assert.ok(span && span.file === `${stream}.log` && Number.isInteger(span.offset) && span.offset >= 0 && Number.isInteger(span.bytes) && span.bytes >= 0, 'Invalid command stream range');
      assert.ok(span.offset + span.bytes <= bytes.length, 'Command stream range exceeds file');
      assert.equal(digest(bytes.subarray(span.offset, span.offset + span.bytes)), span.sha256, 'Command stream digest differs');
      if (span.bytes) spans.push(span);
    }
    let offset = 0;
    for (const span of spans.sort((a, b) => a.offset - b.offset)) { assert.equal(span.offset, offset, 'Orphan or overlapping stream bytes'); offset += span.bytes; }
    assert.equal(offset, bytes.length, 'Unreferenced stream bytes');
  }
  const capturedJson = (command, label) => {
    assert.ok(command.stdout && command.stdout.withheld !== true, label + ' stdout unavailable');
    const { offset, bytes } = command.stdout;
    return JSON.parse(read('stdout.log').subarray(offset, offset + bytes).toString('utf8'));
  };
  if (manifest.engine_revision) {
    const [headId, stateId] = manifest.engine_revision.command_ids ?? [];
    const head = results.get(headId), state = results.get(stateId);
    assert.ok(head?.kind === 'provenance' && state?.kind === 'provenance', 'Missing engine provenance command');
    const output = (command) => read('stdout.log').subarray(command.stdout.offset, command.stdout.offset + command.stdout.bytes).toString('utf8').trim();
    assert.equal(manifest.engine_revision.commit, head.outcome === 'succeeded' ? output(head) : null, 'Engine revision differs from captured Git output');
    assert.equal(manifest.engine_revision.working_tree_clean, state.outcome === 'succeeded' ? output(state) === '' : null, 'Engine working-tree state differs from captured Git output');
  }
  const checkReceipts = [
    ['indexed-documents.json', 'index', {
      succeeded: 'EXECUTED', reconciliation_failed: 'FAILED', not_run: 'BLOCKED',
    }],
    ['test-results.json', 'eval', {
      passed: 'EXECUTED', failed: 'FAILED', receipt_invalid: 'FAILED', not_run: 'BLOCKED',
    }],
    ['okf-conformance.json', 'okf', {
      pass: 'EXECUTED', fail: 'FAILED', error: 'FAILED', receipt_invalid: 'FAILED', not_run: 'BLOCKED',
    }],
  ];
  for (const [name, kind, classifications] of checkReceipts) {
    const receipt = json(name);
    assert.equal(results.get(receipt.command_id)?.kind, kind, `Missing command link: ${name}`);
    assert.ok(Object.hasOwn(classifications, receipt.outcome), `Unknown check outcome: ${name}`);
    assert.equal(receipt.classification, classifications[receipt.outcome],
      `Check classification differs from outcome: ${name}`);
  }
  const indexed = json('indexed-documents.json');
  if (indexed.outcome === 'succeeded') {
    assert.equal(results.get(indexed.command_id).outcome, 'succeeded', 'Reconciliation claims success after index failure');
    assert.ok(Array.isArray(indexed.documents) && Array.isArray(indexed.links) &&
      Array.isArray(indexed.input_files), 'Index reconciliation arrays missing');
    assert.equal(indexed.documents.length, indexed.document_count, 'Indexed-document count mismatch');
    assert.equal(indexed.links.length, indexed.link_count, 'Indexed-link count mismatch');
    const nonempty = (value) => typeof value === 'string' && value.length > 0;
    const safePath = (value) => nonempty(value) && !value.includes('\\') &&
      !value.includes(':') && value.split('/').every((part) => part && part !== '.' && part !== '..');
    const inputs = new Map(), noteIds = new Set(), notePaths = new Set(), linkPairs = new Set();
    for (const input of indexed.input_files) {
      assert.ok(safePath(input.path) && /^[a-f0-9]{64}$/.test(input.sha256) &&
        Number.isInteger(input.bytes) && input.bytes >= 0, 'Invalid hashed input');
      assert.ok(!inputs.has(input.path), 'Duplicate input path');
      inputs.set(input.path, input);
    }
    for (const note of indexed.documents) {
      assert.ok(nonempty(note.id) && safePath(note.path) && note.file === note.path + '.md', 'Indexed note path/file mismatch');
      assert.ok(!noteIds.has(note.id), 'Duplicate indexed note ID');
      assert.ok(!notePaths.has(note.path), 'Duplicate indexed note path');
      noteIds.add(note.id); notePaths.add(note.path);
      const input = inputs.get(note.file);
      assert.ok(input && input.sha256 === note.sha256 && input.bytes === note.bytes, 'Indexed document has no matching hashed input');
    }
    for (const link of indexed.links) {
      // The engine stores outlink paths as targets, not necessarily note IDs.
      assert.ok(noteIds.has(link.source_id) && nonempty(link.target_id), 'Invalid indexed link');
      const key = JSON.stringify([link.source_id, link.target_id]);
      assert.ok(!linkPairs.has(key), 'Duplicate indexed link');
      linkPairs.add(key);
    }
    assert.equal(manifest.input_inventory_sha256, digest(JSON.stringify(indexed.input_files)), 'Input inventory digest differs');
  }
  const queries = jsonl('retrieval-queries.jsonl'), ids = new Set(queries.map((query) => query.id));
  assert.ok(queries.length > 0 && ids.size === queries.length && queries.length === manifest.queries.count, 'Missing or duplicated retrieval query');
  for (const query of queries) assert.ok(typeof query.query === 'string' && query.query.trim() &&
    Array.isArray(query.expected_ids) && query.expected_ids.length > 0 &&
    query.expected_ids.every((id) => typeof id === 'string' && id) &&
    (query.k === undefined || Number.isInteger(query.k) && query.k >= 1 && query.k <= 50), 'Invalid golden query');
  const queriesById = new Map(queries.map((query) => [query.id, query]));
  const calls = new Map();
  for (const event of jsonl('mcp-call-trace.jsonl')) {
    assert.equal(results.get(event.command_id)?.kind, 'mcp', 'MCP trace has no session receipt');
    assert.ok(timestamp(event.timestamp), 'MCP timestamp missing');
    if (event.event === 'request') {
      assert.ok(typeof event.id === 'string' && event.id && !calls.has(event.id) &&
        typeof event.request?.name === 'string' && event.request.arguments &&
        typeof event.request.arguments === 'object' && !Array.isArray(event.request.arguments), 'Invalid MCP request');
      if (event.query_id !== undefined) assert.ok(ids.has(event.query_id), 'Unknown MCP query ID');
      calls.set(event.id, { command_id: event.command_id, query_id: event.query_id,
        request: event.request, completed: false, response: false, error: false });
    } else {
      assert.ok(['response', 'error'].includes(event.event) && calls.has(event.id), 'Orphan MCP response');
      const call = calls.get(event.id);
      assert.equal(call.command_id, event.command_id, 'MCP response changed session');
      assert.equal(call[event.event], false, 'Duplicate MCP response/error');
      // A received error response can be followed by a recorded exception, but
      // a response cannot arrive after the call has already thrown.
      if (event.event === 'response') {
        assert.ok(!call.error && event.response && typeof event.response === 'object' &&
          Array.isArray(event.response.content), 'Missing or invalid MCP response body');
        call.payload = event.response;
      }
      call[event.event] = true;
      call.completed = true;
    }
  }
  assert.ok([...calls.values()].every((call) => call.completed), 'Unfinished MCP call');
  const successfulPayload = (call) => {
    assert.ok(call.response && !call.error && call.payload.isError !== true, 'Claimed MCP retrieval has no successful response');
    const block = call.payload.content.find((item) => item?.type === 'text');
    assert.ok(typeof block?.text === 'string', 'Missing MCP JSON response text');
    const parsed = JSON.parse(block.text);
    assert.ok(parsed !== null && typeof parsed === 'object' && !parsed.error, 'MCP response is not a successful JSON result');
    return parsed;
  };
  const retrievals = jsonl('retrieval-results.jsonl');
  const cliIds = new Set(), cliCommands = new Set(), searches = new Map(), notes = new Map(), usedCalls = new Set();
  for (const result of retrievals) {
    assert.ok(ids.has(result.query_id) && results.has(result.command_id), 'Retrieval result has missing query/command link');
    assert.ok(['cli', 'mcp', 'mcp-note'].includes(result.channel), 'Unknown retrieval channel');
    const command = results.get(result.command_id);
    const query = queriesById.get(result.query_id);
    if (result.channel === 'cli') {
      assert.equal(command.kind, 'query', 'CLI retrieval linked to wrong command kind');
      assert.ok(!cliIds.has(result.query_id) && !cliCommands.has(command.id), 'Duplicate CLI retrieval receipt');
      assert.equal(command.argv.at(-1), query.query, 'CLI retrieval query differs from command');
      assert.equal(result.classification, command.classification, 'CLI retrieval classification differs');
      assert.equal(result.outcome, command.outcome, 'CLI retrieval outcome differs');
      assert.deepEqual(result.stdout, command.stdout, 'CLI retrieval stdout differs');
      assert.deepEqual(result.stderr, command.stderr, 'CLI retrieval stderr differs');
      cliIds.add(result.query_id); cliCommands.add(command.id);
      continue;
    }
    assert.equal(command.kind, 'mcp', 'MCP retrieval linked to wrong command kind');
    assert.ok(calls.has(result.call_id) && !usedCalls.has(result.call_id), 'Missing or duplicate MCP retrieval call');
    const call = calls.get(result.call_id);
    assert.equal(call.command_id, result.command_id, 'Retrieval result changed MCP session');
    assert.equal(call.query_id, result.query_id, 'Retrieval result changed MCP query');
    assert.equal(result.classification, 'EXECUTED', 'Invalid MCP retrieval classification');
    assert.equal(result.outcome, 'returned', 'Invalid MCP retrieval outcome');
    const payload = successfulPayload(call);
    if (result.channel === 'mcp') {
      const k = query.k ?? 10;
      assert.equal(call.request.name, k <= 20 ? 'search_with_context' : 'search', 'MCP search tool differs from query contract');
      assert.equal(call.request.arguments.query, query.query, 'MCP request query differs');
      assert.equal(call.request.arguments.k, k, 'MCP request limit differs');
      assert.ok(Array.isArray(payload) && payload.length <= k &&
        payload.every((hit) => typeof hit?.id === 'string' && hit.id), 'Invalid MCP search payload');
      assert.deepEqual(result.results, payload, 'MCP search payload differs from recorded response');
      assert.ok(!searches.has(result.query_id), 'Duplicate MCP search receipt');
      searches.set(result.query_id, { result, payload });
    } else {
      assert.equal(call.request.name, 'get_note', 'MCP note receipt linked to wrong tool');
      assert.ok(!Array.isArray(payload) && payload.id === call.request.arguments.id, 'MCP note ID differs from request');
      assert.deepEqual(result.result, payload, 'MCP note payload differs from recorded response');
      assert.ok(!notes.has(result.query_id), 'Duplicate MCP note receipt');
      notes.set(result.query_id, { result, payload });
    }
    usedCalls.add(result.call_id);
  }
  for (const id of ids) assert.ok(cliIds.has(id), 'Missing CLI retrieval receipt');
  for (const [id, note] of notes) {
    const search = searches.get(id);
    assert.ok(search && search.payload[0]?.id === note.payload.id &&
      search.result.command_id === note.result.command_id, 'MCP note is not the recorded top search hit');
  }
  const mcpSucceeded = [...results.values()].some((item) => item.kind === 'mcp' && item.outcome === 'succeeded');
  if (mcpSucceeded) {
    for (const command of results.values()) {
      if (command.kind !== 'mcp' || command.outcome !== 'succeeded') continue;
      const vaultCalls = [...calls.values()].filter((call) => call.command_id === command.id && call.request.name === 'list_vaults');
      assert.equal(vaultCalls.length, 1, 'Missing or duplicate served-vault identity response');
      const served = successfulPayload(vaultCalls[0]);
      assert.ok(Array.isArray(served) && served.length === 1 && typeof manifest.vault === 'string' &&
        served[0]?.root === manifest.vault && served[0]?.notes === indexed.document_count,
        'Served vault identity or note count differs from index');
    }
    for (const call of calls.values()) {
      if (results.get(call.command_id).outcome !== 'succeeded') continue;
      successfulPayload(call);
    }
    for (const id of ids) {
      const search = searches.get(id);
      assert.ok(search && results.get(search.result.command_id).outcome === 'succeeded', 'Missing successful MCP retrieval receipt');
      if (search.payload.length) assert.ok(notes.has(id), 'Missing top-note MCP receipt');
    }
  }
  // These are comparisons of captured IDs, not independent semantic or citation verification.
  const mcpScores = [...searches].map(([id, { payload }]) => {
    const expected = new Set(queriesById.get(id).expected_ids);
    const returned = payload.map((hit) => hit.id);
    const rank = returned.findIndex((hit) => expected.has(hit)) + 1;
    return { recall: expected.size ? [...expected].filter((hit) => returned.includes(hit)).length / expected.size : 0,
      mrr: rank ? 1 / rank : 0 };
  });
  const mcpGolden = {
    scope: 'captured_mcp_hit_ids_only',
    evaluated_queries: mcpScores.length,
    total_queries: ids.size,
    complete: mcpSucceeded && mcpScores.length === ids.size,
    mean_recall_at_k: mcpScores.length ? mcpScores.reduce((sum, score) => sum + score.recall, 0) / mcpScores.length : null,
    mean_mrr: mcpScores.length ? mcpScores.reduce((sum, score) => sum + score.mrr, 0) / mcpScores.length : null,
  };
  const evaluation = json('test-results.json');
  const evalCommand = results.get(evaluation.command_id);
  if (evaluation.report) {
    assert.equal(evalCommand.outcome, 'succeeded', 'Evaluation report claims execution after command failure');
    assert.deepEqual(evaluation.report, capturedJson(evalCommand, 'Evaluation'), 'Evaluation report differs from captured stdout');
    const report = evaluation.report;
    assert.ok(Array.isArray(report.results) && report.results.length === queries.length, 'Golden report query count differs');
    const metrics = report.results.map((item, i) => {
      const query = queries[i], k = query.k ?? 10;
      assert.equal(item.query, query.query, 'Golden report query differs');
      assert.equal(item.k, k, 'Golden report limit differs');
      assert.ok(Array.isArray(item.hit_ids) && item.hit_ids.length <= k &&
        item.hit_ids.every((id) => typeof id === 'string' && id), 'Invalid golden hit IDs');
      const hits = new Set(item.hit_ids);
      const recall = query.expected_ids.filter((id) => hits.has(id)).length / query.expected_ids.length;
      const rank = item.hit_ids.findIndex((id) => query.expected_ids.includes(id)) + 1;
      const mrr = rank ? 1 / rank : 0;
      assert.equal(item.recall_at_k, recall, 'Golden recall differs from captured IDs');
      assert.equal(item.mrr, mrr, 'Golden MRR differs from captured IDs');
      if (query.expected_parent) assert.equal(typeof item.parent_ok, 'boolean', 'Golden parent assertion missing');
      return { recall, mrr, passed: recall === 1 && mrr > 0 && (!query.expected_parent || item.parent_ok === true) };
    });
    assert.equal(report.mean_recall, metrics.reduce((sum, item) => sum + item.recall, 0) / metrics.length, 'Golden aggregate recall differs');
    assert.equal(report.mean_mrr, metrics.reduce((sum, item) => sum + item.mrr, 0) / metrics.length, 'Golden aggregate MRR differs');
    const enriched = report.results.filter((item) => item.parent_ok !== undefined);
    if (enriched.length) assert.equal(report.enrichment_rate, enriched.filter((item) => item.parent_ok).length / enriched.length, 'Golden enrichment rate differs');
    assert.equal(evaluation.outcome, metrics.every((item) => item.passed) ? 'passed' : 'failed', 'Golden outcome differs from assertions');
  } else assert.notEqual(evaluation.outcome, 'passed', 'Golden pass missing captured report');

  const okf = json('okf-conformance.json'), okfCommand = results.get(okf.command_id);
  if (okf.receipt) {
    assert.deepEqual(okf.receipt, capturedJson(okfCommand, 'OKF'), 'OKF receipt differs from captured stdout');
    const status = okf.receipt.status;
    assert.ok(['pass', 'fail', 'error'].includes(status), 'Unknown OKF status');
    assert.equal({ pass: 0, fail: 1, error: 2 }[status], okfCommand.exit_code, 'OKF receipt contradicts actual exit');
    assert.equal(okf.exit_code, okfCommand.exit_code, 'OKF wrapper exit differs');
    assert.equal(okf.outcome, status, 'OKF wrapper outcome differs');
    assert.ok(Array.isArray(okf.receipt.checks), 'Missing OKF checks');
    const checkIds = new Set();
    for (const check of okf.receipt.checks) {
      assert.ok(typeof check.id === 'string' && check.id && !checkIds.has(check.id) &&
        ['required', 'control', 'diagnostic', 'producer'].includes(check.stage) && ['pass', 'fail'].includes(check.status), 'Invalid or duplicate OKF check');
      checkIds.add(check.id);
    }
    if (status === 'pass') {
      for (const id of ['manifest-free-okf-cli-index-and-query', 'manifest-free-okf-mcp']) {
        assert.ok(okf.receipt.checks.some((check) => check.id === id && check.stage === 'required' && check.status === 'pass'), 'Required OKF check missing or failed');
      }
      assert.ok(okf.receipt.checks.filter((check) => check.stage === 'required').every((check) => check.status === 'pass'), 'Required OKF check failed');
      if (okf.receipt.profile === 'okf-consumer-release-gate') {
        for (const [id, stage] of [['tldw-fixture-producer', 'producer'], ['tldw-fixture-consumer', 'required']]) {
          assert.ok(okf.receipt.checks.some((check) => check.id === id && check.stage === stage && check.status === 'pass'),
            'Required TL;DW fixture check missing or failed');
        }
      }
    }
  } else assert.notEqual(okf.outcome, 'pass', 'OKF pass missing captured receipt');
  if (manifest.classification === 'EXECUTED') {
    assert.ok([...results.values()].every((item) => item.classification === 'EXECUTED') &&
      indexed.outcome === 'succeeded' && evaluation.outcome === 'passed' && okf.outcome === 'pass' &&
      manifest.source_inputs_unchanged === true, 'Successful run summary contradicts failed or incomplete checks');
  }
  for (const kind of requireSuccess) {
    const matching = [...results.values()].filter((item) => item.kind === kind);
    assert.ok(matching.length && matching.every((item) => item.outcome === 'succeeded'), `Required execution did not succeed: ${kind}`);
    if (kind === 'index') {
      assert.equal(indexed.outcome, 'succeeded', 'Required index reconciliation did not succeed');
      assert.equal(results.get(indexed.command_id).outcome, 'succeeded', 'Required index receipt links to a failed command');
      assert.equal(manifest.source_inputs_unchanged, true, 'Source input stability not established');
    }
    if (kind === 'mcp') assert.ok(mcpGolden.complete, 'Required MCP receipt coverage is incomplete');
    if (kind === 'eval') assert.equal(evaluation.outcome, 'passed', 'Golden expectations did not pass');
    if (kind === 'okf') assert.equal(okf.outcome, 'pass', 'OKF acceptance did not pass');
  }
  return { status: 'pass', scope: 'artifact_integrity_and_receipt_linkage_only',
    execution_classification: manifest.classification, commands: results.size, mcp_calls: calls.size,
    cli_golden_outcome: json('test-results.json').outcome, mcp_golden: mcpGolden,
    authenticity_verified: false, results_independently_verified: false };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [directory, flag, kinds] = process.argv.slice(2);
    assert.ok(directory && (!flag || flag === '--require-success' && kinds), 'Usage: verify-execution-audit.mjs DIRECTORY [--require-success index,query,mcp]');
    process.stdout.write(JSON.stringify(verifyBundle(directory, { requireSuccess: kinds?.split(',') ?? [] })) + '\n');
  } catch (error) { process.stderr.write(String(error) + '\n'); process.exitCode = 1; }
}
