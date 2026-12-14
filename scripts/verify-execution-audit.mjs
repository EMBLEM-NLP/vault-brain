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
  for (const [name, kind] of [['indexed-documents.json', 'index'], ['test-results.json', 'eval'], ['okf-conformance.json', 'okf']]) {
    const receipt = json(name);
    assert.equal(results.get(receipt.command_id)?.kind, kind, `Missing command link: ${name}`);
  }
  const indexed = json('indexed-documents.json');
  if (indexed.outcome === 'succeeded') {
    assert.equal(indexed.documents.length, indexed.document_count, 'Indexed-document count mismatch');
    assert.equal(indexed.links.length, indexed.link_count, 'Indexed-link count mismatch');
    for (const note of indexed.documents) assert.ok(indexed.input_files.some((file) => file.path === note.file && file.sha256 === note.sha256), 'Indexed document has no hashed input');
  }
  const queries = jsonl('retrieval-queries.jsonl'), ids = new Set(queries.map((query) => query.id));
  assert.ok(queries.length > 0 && ids.size === queries.length && queries.length === manifest.queries.count, 'Missing or duplicated retrieval query');
  const calls = new Map();
  for (const event of jsonl('mcp-call-trace.jsonl')) {
    assert.equal(results.get(event.command_id)?.kind, 'mcp', 'MCP trace has no session receipt');
    assert.ok(timestamp(event.timestamp), 'MCP timestamp missing');
    if (event.event === 'request') {
      assert.ok(!calls.has(event.id) && event.request?.name && event.request?.arguments, 'Invalid MCP request');
      calls.set(event.id, { command_id: event.command_id, query_id: event.query_id, completed: false, response: false, error: false });
    } else {
      assert.ok(['response', 'error'].includes(event.event) && calls.has(event.id), 'Orphan MCP response');
      assert.equal(calls.get(event.id).command_id, event.command_id, 'MCP response changed session');
      assert.equal(calls.get(event.id)[event.event], false, 'Duplicate MCP response/error');
      calls.get(event.id)[event.event] = true;
      calls.get(event.id).completed = true;
    }
  }
  assert.ok([...calls.values()].every((call) => call.completed), 'Unfinished MCP call');
  const retrievals = jsonl('retrieval-results.jsonl');
  for (const result of retrievals) {
    assert.ok(ids.has(result.query_id) && results.has(result.command_id), 'Retrieval result has missing query/command link');
    if (result.channel.startsWith('mcp')) {
      assert.ok(calls.has(result.call_id), 'Retrieval result has missing MCP call');
      assert.equal(calls.get(result.call_id).command_id, result.command_id, 'Retrieval result changed MCP session');
      assert.equal(calls.get(result.call_id).query_id, result.query_id, 'Retrieval result changed MCP query');
    }
  }
  for (const id of ids) assert.ok(retrievals.some((item) => item.query_id === id && item.channel === 'cli'), 'Missing CLI retrieval receipt');
  if ([...results.values()].some((item) => item.kind === 'mcp' && item.outcome === 'succeeded')) {
    for (const id of ids) assert.ok(retrievals.some((item) => item.query_id === id && item.channel === 'mcp'), 'Missing MCP retrieval receipt');
  }
  const okf = json('okf-conformance.json');
  if (okf.receipt) assert.equal({ pass: 0, fail: 1, error: 2 }[okf.receipt.status], results.get(okf.command_id).exit_code, 'OKF receipt contradicts actual exit');
  for (const kind of requireSuccess) {
    const matching = [...results.values()].filter((item) => item.kind === kind);
    assert.ok(matching.length && matching.every((item) => item.outcome === 'succeeded'), `Required execution did not succeed: ${kind}`);
    if (kind === 'eval') assert.equal(json('test-results.json').outcome, 'passed', 'Golden expectations did not pass');
  }
  return { status: 'pass', scope: 'artifact_integrity_and_receipt_linkage_only',
    execution_classification: manifest.classification, commands: results.size, mcp_calls: calls.size,
    authenticity_verified: false, results_independently_verified: false };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [directory, flag, kinds] = process.argv.slice(2);
    assert.ok(directory && (!flag || flag === '--require-success' && kinds), 'Usage: verify-execution-audit.mjs DIRECTORY [--require-success index,query,mcp]');
    process.stdout.write(JSON.stringify(verifyBundle(directory, { requireSuccess: kinds?.split(',') ?? [] })) + '\n');
  } catch (error) { process.stderr.write(String(error) + '\n'); process.exitCode = 1; }
}
