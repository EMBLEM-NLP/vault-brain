#!/usr/bin/env node
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { AuditBundle, childEnvironment, now, sha256 } from './lib/execution-evidence.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const flags = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  const flag = process.argv[i], value = process.argv[i + 1];
  if (!['--vault', '--out', '--queries', '--sources', '--timeout-ms'].includes(flag) || !value || flags.has(flag))
    throw new Error('Usage: execution-audit.mjs --vault PATH --out NEW_DIRECTORY --queries JSON [--sources JSON] [--timeout-ms N]');
  flags.set(flag, value);
}
if (!['--vault', '--out', '--queries'].every((flag) => flags.has(flag)))
  throw new Error('--vault, --out and --queries are required');
const vault = realpathSync(path.resolve(flags.get('--vault')));
const timeoutMs = Number(flags.get('--timeout-ms') ?? 30_000);
if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000)
  throw new Error('--timeout-ms must be an integer from 100 to 120000');
const bundle = new AuditBundle(flags.get('--out'), vault);
const started = now();
const manifest = { run_id: randomUUID(), started_at: started, invocation: [process.execPath, ...process.argv.slice(1)],
  vault, engine_root: repo, evidence_complete: false, historical_execution_verified: false,
  capture_scope: 'CLI process output and MCP SDK tool-call boundary; no historical execution is reconstructed',
  redaction: 'Known credential patterns and secret-valued environment entries, before persistence; review before sharing',
  limitations: ['Hashes establish byte integrity, not authenticity or independent verification.',
    'Declared source URLs, revisions and capture dates are not freshly fetched by this command.',
    'The OKF harness receipt is captured; its internal subprocess and MCP calls are not separately traced.'],
};
const cli = (...args) => [process.execPath, '--import', path.join(repo, 'node_modules/tsx/dist/loader.mjs'), path.join(repo, 'src/cli.ts'), ...args];
const run = (kind, argv) => bundle.command(kind, argv, { cwd: repo, timeoutMs });
const blocked = (kind, argv, reason) => bundle.blocked(kind, argv, repo, reason);
const notRun = (reason) => ({ classification: 'BLOCKED', outcome: 'not_run', reason });
bundle.json('environment.json', { observed_at: started, platform: os.platform(), release: os.release(),
  arch: os.arch(), node: process.version, versions: process.versions, node_executable: process.execPath,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, environment_variables: 'Not captured' });
for (const name of ['indexed-documents.json', 'okf-conformance.json', 'test-results.json'])
  bundle.json(name, notRun('Operation has not run; inspect run-manifest.json for a fatal error'));

function inventory(root) {
  const files = [];
  for (const name of ['.brain', '.brain/manifest.yaml', '.brain/vault-brain.sqlite', '.brain/vault-brain.sqlite-wal', '.brain/vault-brain.sqlite-shm']) {
    const stat = lstatSync(path.join(root, name), { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw new Error(`Vault contract/index path must not be a symlink: ${name}`);
  }
  const contract = path.join(root, '.brain/manifest.yaml');
  const standaloneOkf = !existsSync(contract);
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (standaloneOkf && entry.name.startsWith('.')) continue;
      // The manifest-backed loader applies these exclusions to directories only.
      const ignoredDirectory = entry.name.startsWith('.') || ['node_modules', '_quartz', 'scripts'].includes(entry.name);
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (standaloneOkf || !ignoredDirectory) walk(absolute);
      } else if (entry.isSymbolicLink() && (standaloneOkf || !ignoredDirectory || entry.name.endsWith('.md'))) {
        throw new Error(`Vault symlinks are not accepted: ${path.relative(root, absolute)}`);
      } else if (entry.isFile() && (standaloneOkf ||
        (entry.name.endsWith('.md') && !['README.md', 'CLAUDE.md', 'AGENTS.md'].includes(entry.name)))) {
        const bytes = readFileSync(absolute);
        files.push({ path: path.relative(root, absolute).split(path.sep).join('/'), bytes: bytes.length, sha256: sha256(bytes) });
      }
    }
  };
  walk(root);
  // Read the exact contract file; never scan the generated .brain directory.
  if (!standaloneOkf) {
    if (lstatSync(contract).isSymbolicLink()) throw new Error('Vault manifest must not be a symlink');
    const bytes = readFileSync(contract);
    files.push({ path: '.brain/manifest.yaml', bytes: bytes.length, sha256: sha256(bytes) });
  }
  return files;
}

async function mcp(queries) {
  const argv = cli('serve', vault);
  const op = bundle.begin('mcp', argv, repo);
  let client, transport, established = false, successful = false, problem, stderrBytes = 0, stderrWithheld = false;
  const stderrChunks = [];
  let callNumber = 0;
  const call = async (name, args, queryId) => {
    const id = `mcp-${++callNumber}`;
    const request = { name, arguments: args };
    bundle.event('mcp-call-trace.jsonl', { event: 'request', id, command_id: op.id, query_id: queryId,
      timestamp: now(), boundary: 'MCP SDK callTool', request });
    try {
      const response = await client.callTool(request, undefined, { timeout: timeoutMs });
      const content = response.content?.find((item) => item.type === 'text')?.text;
      let parsed;
      try {
        parsed = content ? JSON.parse(content) : null;
      } catch (error) {
        bundle.event('mcp-call-trace.jsonl', { event: 'response', id, command_id: op.id, timestamp: now(), response });
        throw error;
      }
      // Normalize the JSON text block after structured redaction so the saved
      // SDK response and the separately saved retrieval value can be compared.
      const captured = { ...response, content: response.content?.map((item, index, items) =>
        item.type === 'text' && index === items.findIndex((candidate) => candidate.type === 'text')
          ? { ...item, text: JSON.stringify(bundle.redact(parsed)) } : item) };
      bundle.event('mcp-call-trace.jsonl', { event: 'response', id, command_id: op.id, timestamp: now(),
        representation: 'redacted SDK response; JSON text normalized', response: captured });
      if (response.isError || parsed?.error) throw new Error(`${name}: ${parsed?.error ?? 'MCP error response'}`);
      return { id, parsed };
    } catch (error) {
      bundle.event('mcp-call-trace.jsonl', { event: 'error', id, command_id: op.id, timestamp: now(), error: String(error) });
      throw error;
    }
  };
  try {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
    transport = new StdioClientTransport({ command: argv[0], args: argv.slice(1), cwd: repo, env: childEnvironment(), stderr: 'pipe' });
    transport.stderr?.on('data', (chunk) => {
      stderrBytes += chunk.length;
      if (stderrBytes > 16 * 1024 * 1024) { stderrWithheld = true; return; }
      stderrChunks.push(Buffer.from(chunk));
    });
    client = new Client({ name: 'vault-brain-execution-audit', version: '1.0.0' });
    await client.connect(transport, { timeout: timeoutMs });
    established = true;
    for (const [index, query] of queries.entries()) {
      const queryId = `query-${index + 1}`;
      const result = await call((query.k ?? 10) <= 20 ? 'search_with_context' : 'search', { query: query.query, k: query.k ?? 10 }, queryId);
      if (!Array.isArray(result.parsed)) throw new Error('MCP search did not return an array');
      bundle.event('retrieval-results.jsonl', { query_id: queryId, channel: 'mcp', command_id: op.id, call_id: result.id,
        classification: 'EXECUTED', outcome: 'returned', results: result.parsed });
      if (result.parsed?.[0]?.id) {
        const note = await call('get_note', { id: result.parsed[0].id }, queryId);
        bundle.event('retrieval-results.jsonl', { query_id: queryId, channel: 'mcp-note', command_id: op.id,
          call_id: note.id, classification: 'EXECUTED', outcome: 'returned', result: note.parsed });
      }
    }
    const served = await call('list_vaults', {});
    if (served.parsed?.length !== 1 || path.resolve(served.parsed[0].root) !== vault) throw new Error('MCP served a different vault');
    successful = true;
  } catch (error) { problem = String(error); }
  finally {
    try { await client?.close(); } catch (error) { successful = false; problem = String(error); }
    if (stderrWithheld) { successful = false; problem = 'MCP stderr exceeded capture limit; stream withheld'; }
    bundle.finish(op, { classification: successful ? 'EXECUTED' : established ? 'FAILED' : 'BLOCKED',
      outcome: successful ? 'succeeded' : 'failed', execution_observed: established,
      exit_code: null, exit_code_observed: false, signal: null, session_established: established,
      capture_scope: 'MCP tool boundary; SDK transport does not expose the child exit code or raw stdout',
      termination: 'client.close requested', ...(problem ? { error: problem } : {}),
      stdout: bundle.stream('stdout.log', Buffer.alloc(0)),
      stderr: { ...bundle.stream('stderr.log', stderrWithheld ? Buffer.from('[OUTPUT LIMIT REACHED; entire stream withheld]\n') : Buffer.concat(stderrChunks)),
        original_bytes: stderrBytes, withheld: stderrWithheld } });
  }
}

let failed = false, fatal;
try {
  const queryFile = path.resolve(flags.get('--queries'));
  const queryBytes = readFileSync(queryFile);
  const queries = JSON.parse(queryBytes);
  if (!Array.isArray(queries) || !queries.length || queries.some((q) => typeof q.query !== 'string' || !q.query.trim() ||
    !Array.isArray(q.expected_ids) || !q.expected_ids.length || q.expected_ids.some((id) => typeof id !== 'string' || !id) ||
    (q.k !== undefined && (!Number.isInteger(q.k) || q.k < 1 || q.k > 50)) ||
    (q.expected_parent !== undefined && (typeof q.expected_parent !== 'string' || !q.expected_parent)))) throw new Error('Nonempty valid GoldenQuery array required');
  manifest.queries = { path: queryFile, sha256: sha256(queryBytes), count: queries.length };
  let sources = {};
  if (flags.has('--sources')) {
    const file = path.resolve(flags.get('--sources')), bytes = readFileSync(file);
    sources = JSON.parse(bytes);
    manifest.declared_sources = { path: file, sha256: sha256(bytes), provenance: 'Caller-supplied snapshot metadata', contents: sources };
  }
  for (const [i, query] of queries.entries()) bundle.event('retrieval-queries.jsonl', { id: `query-${i + 1}`, ...query });
  const head = await run('provenance', ['git', 'rev-parse', 'HEAD']);
  const state = await run('provenance', ['git', 'status', '--porcelain=v1']);
  manifest.engine_revision = { commit: head.exit_code === 0 ? head.raw_stdout.trim() : null,
    working_tree_clean: state.exit_code === 0 ? state.raw_stdout.trim() === '' : null,
    command_ids: [head.id, state.id] };
  const tracked = await run('provenance', ['git', 'ls-files']);
  manifest.engine_files = [...new Set([...tracked.raw_stdout.trim().split('\n').filter((name) => name.startsWith('src/') || name === 'package.json' || name === 'package-lock.json'),
    'scripts/execution-audit.mjs', 'scripts/lib/execution-evidence.mjs', 'scripts/verify-execution-audit.mjs', 'scripts/check-okf.mjs'])]
    .filter((name) => existsSync(path.join(repo, name)) && lstatSync(path.join(repo, name)).isFile())
    .map((name) => ({ path: name, sha256: sha256(readFileSync(path.join(repo, name))) }));
  const inputs = inventory(vault);
  manifest.input_inventory_sha256 = sha256(JSON.stringify(inputs));
  const databasePath = path.join(vault, '.brain/vault-brain.sqlite');
  manifest.index_state_before = existsSync(databasePath)
    ? { exists: true, sha256: sha256(readFileSync(databasePath)) }
    : { exists: false };
  const index = await run('index', cli('index', vault));
  let indexUsable = index.outcome === 'succeeded';
  if (indexUsable) {
    try {
      const Database = require('better-sqlite3');
      const db = new Database(path.join(vault, '.brain/vault-brain.sqlite'), { readonly: true, fileMustExist: true });
      let indexed, links;
      try { indexed = db.prepare('SELECT id, path FROM notes ORDER BY id').all(); links = db.prepare('SELECT source_id, target_id FROM links ORDER BY source_id, target_id').all(); }
      finally { db.close(); }
      const documents = indexed.map((note) => {
        const sourcePath = `${note.path}.md`, input = inputs.find((item) => item.path === sourcePath);
        if (!input) throw new Error(`Indexed path is absent from hashed inputs: ${sourcePath}`);
        const source = sources.documents?.find((item) => item.path === sourcePath) ?? null;
        if (source?.sha256 && source.sha256 !== input.sha256) throw new Error(`Declared source hash differs: ${sourcePath}`);
        return { ...note, file: sourcePath, sha256: input.sha256, bytes: input.bytes, declared_source: source };
      });
      bundle.json('indexed-documents.json', { classification: 'EXECUTED', outcome: 'succeeded', command_id: index.id,
        observed_at: now(), reconciliation: 'Actual SQLite notes joined to pre-execution SHA-256 input inventory',
        documents, document_count: documents.length, links, link_count: links.length, input_files: inputs });
    } catch (error) {
      indexUsable = false; failed = true;
      bundle.json('indexed-documents.json', { classification: 'FAILED', outcome: 'reconciliation_failed', command_id: index.id,
        error: String(error), input_files: inputs });
    }
  } else bundle.json('indexed-documents.json', { ...notRun('Index command failed; no indexed-document claim is made'), command_id: index.id, input_files: inputs });
  for (const [i, query] of queries.entries()) {
    const argv = cli('query', vault, query.query);
    const result = indexUsable ? await run('query', argv) : blocked('query', argv, 'Successful index reconciliation is required');
    bundle.event('retrieval-results.jsonl', { query_id: `query-${i + 1}`, channel: 'cli', command_id: result.id,
      classification: result.classification, outcome: result.outcome, stdout: result.stdout, stderr: result.stderr });
  }
  if (indexUsable) await mcp(queries); else blocked('mcp', cli('serve', vault), 'Successful index reconciliation is required');
  const evaluation = indexUsable ? await run('eval', cli('eval', vault, queryFile, '--db')) : blocked('eval', cli('eval', vault, queryFile, '--db'), 'Successful index reconciliation is required');
  try {
    if (evaluation.outcome !== 'succeeded') throw new Error('Evaluation command did not succeed');
    const report = JSON.parse(evaluation.raw_stdout);
    const passed = Array.isArray(report.results) && report.results.length === queries.length &&
      report.results.every((result, i) => result.query === queries[i].query && result.k === (queries[i].k ?? 10) &&
        result.recall_at_k === 1 && result.mrr > 0 && (!queries[i].expected_parent || result.parent_ok === true));
    if (!passed) failed = true;
    bundle.json('test-results.json', { command_id: evaluation.id, classification: passed ? 'EXECUTED' : 'FAILED',
      outcome: passed ? 'passed' : 'failed', assertion: 'Every expected id retrieved within k; supplied parent expectations satisfied',
      note: 'CLI exit zero alone does not pass golden expectations. Not independent result verification.', report });
  } catch (error) {
    failed = true;
    bundle.json('test-results.json', { classification: evaluation.execution_observed ? 'FAILED' : 'BLOCKED',
      outcome: evaluation.execution_observed ? 'receipt_invalid' : 'not_run', reason: String(error), command_id: evaluation.id });
  }
  const okf = await run('okf', [process.execPath, path.join(repo, 'scripts/check-okf.mjs')]);
  try {
    const receipt = JSON.parse(okf.raw_stdout);
    const expectedExit = { pass: 0, fail: 1, error: 2 }[receipt.status];
    if (expectedExit === undefined || expectedExit !== okf.exit_code || !Array.isArray(receipt.checks)) throw new Error('OKF receipt is absent, invalid, or contradicts the observed exit code');
    bundle.json('okf-conformance.json', { command_id: okf.id, classification: receipt.status === 'pass' ? 'EXECUTED' : 'FAILED',
      outcome: receipt.status, exit_code: okf.exit_code, scope: 'Synthetic OKF consumer baseline; not certification or a historical receipt', receipt });
  } catch (error) {
    failed = true;
    bundle.json('okf-conformance.json', { classification: okf.execution_observed ? 'FAILED' : 'BLOCKED',
      outcome: okf.execution_observed ? 'receipt_invalid' : 'not_run', reason: String(error), command_id: okf.id, exit_code: okf.exit_code });
  }
  manifest.source_inputs_unchanged = JSON.stringify(inputs) === JSON.stringify(inventory(vault));
  if (!manifest.source_inputs_unchanged) failed = true;
  manifest.evidence_complete = true;
} catch (error) { fatal = String(error); failed = true; }
finally {
  failed ||= bundle.operations.some((operation) => operation.classification !== 'EXECUTED');
  const classification = fatal ? 'BLOCKED' : failed ? 'FAILED' : 'EXECUTED';
  bundle.seal({ ...manifest, finished_at: now(), classification, outcome: fatal ? 'incomplete' : failed ? 'failed_checks' : 'succeeded',
    ...(fatal ? { fatal_error: fatal } : {}) });
  process.stdout.write(JSON.stringify({ classification, evidence_complete: manifest.evidence_complete, bundle: bundle.dir }) + '\n');
  process.exitCode = fatal ? 2 : failed ? 1 : 0;
}
