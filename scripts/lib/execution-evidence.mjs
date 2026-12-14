import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';

export const ARTIFACTS = [
  'run-manifest.json', 'environment.json', 'commands.jsonl', 'stdout.log', 'stderr.log',
  'indexed-documents.json', 'retrieval-queries.jsonl', 'retrieval-results.jsonl',
  'mcp-call-trace.jsonl', 'okf-conformance.json', 'test-results.json',
];
export const now = () => new Date().toISOString();
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sensitiveKey = /^(?:authorization|proxy-authorization|cookie|set-cookie|password|passwd|token|secret|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|.*[_-](?:token|secret|password))$/i;
const secretFlag = /^--(?:password|token|secret|api-key|access-token)$/i;

/** Redaction precedes persistence. Buffers are joined before filtering split secrets. */
export function makeRedactor(extraSecrets = []) {
  const secrets = [...extraSecrets, ...Object.entries(process.env)
    .filter(([key]) => /TOKEN|SECRET|PASSWORD|(?:API|PRIVATE)_?KEY|AUTHORIZATION/i.test(key))
    .map(([, value]) => value)].filter((value) => typeof value === 'string' && value.length >= 8)
    .sort((a, b) => b.length - a.length);
  function redact(value) {
    if (Array.isArray(value)) return value.map((item, i) =>
      i > 0 && secretFlag.test(value[i - 1]) ? '[REDACTED]' : redact(item));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
      .map(([key, item]) => [key, sensitiveKey.test(key) ? '[REDACTED]' : redact(item)]));
    if (typeof value !== 'string') return value;
    let text = value;
    for (const secret of secrets) text = text.split(secret).join('[REDACTED]');
    text = text
      .replace(/\b(?:gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
      .replace(/(\b(?:authorization|proxy-authorization)\s*[:=]\s*)(?:Bearer|Basic)\s+[^\s"'<>]+/gi, '$1[REDACTED]')
      .replace(/(\b(?:api[-_]?key|access[-_]?token|refresh[-_]?token|password|client[-_]?secret|secret|token)\b["']?\s*[:=]\s*["']?)([^\s"',}]+)/gi, '$1[REDACTED]')
      .replace(/(--(?:password|token|secret|api-key|access-token)=)[^\s"']+/gi, '$1[REDACTED]')
      .replace(/(https?:\/\/)[^/\s:@]+:[^@\s/]+@/gi, '$1[REDACTED]@')
      .replace(/([?&](?:token|key|secret|signature|x-amz-signature|x-amz-credential)=)[^&\s"']+/gi, '$1[REDACTED]');
    return text;
  }
  return redact;
}

export function childEnvironment() {
  return Object.fromEntries(['PATH', 'HOME', 'USERPROFILE', 'TMPDIR', 'TMP', 'TEMP',
    'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'LANG', 'LC_ALL', 'TZ', 'CI']
    .filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
}

export function artifactPath(dir, name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(name))
    throw new Error(`Unsafe artifact name: ${name}`);
  const file = path.join(dir, name);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.isSymbolicLink()))
    throw new Error(`Artifact is not a regular file: ${name}`);
  return file;
}

export class AuditBundle {
  constructor(out, vault, { secrets = [] } = {}) {
    this.dir = path.resolve(out);
    if (existsSync(this.dir)) throw new Error('Output directory must be new; receipts cannot be overwritten');
    mkdirSync(path.dirname(this.dir), { recursive: true });
    this.dir = path.join(realpathSync(path.dirname(this.dir)), path.basename(this.dir));
    const relative = path.relative(realpathSync(vault), this.dir);
    if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative)))
      throw new Error('Output directory must be outside the vault');
    mkdirSync(this.dir, { mode: 0o700 });
    this.redact = makeRedactor(secrets);
    this.operations = [];
    this.sequence = 0;
    for (const name of ARTIFACTS) writeFileSync(artifactPath(this.dir, name), '', { mode: 0o600 });
  }
  json(name, value) {
    writeFileSync(artifactPath(this.dir, name), JSON.stringify(this.redact(value), null, 2) + '\n', { mode: 0o600 });
  }
  event(name, value) {
    appendFileSync(artifactPath(this.dir, name), JSON.stringify(this.redact(value)) + '\n');
  }
  stream(name, bytes) {
    const file = artifactPath(this.dir, name);
    const output = Buffer.from(this.redact(Buffer.from(bytes).toString('utf8')));
    const receipt = { file: name, offset: lstatSync(file).size, bytes: output.length,
      sha256: sha256(output), original_bytes: bytes.length, redaction_applied: true };
    appendFileSync(file, output);
    return receipt;
  }
  begin(kind, argv, cwd) {
    const op = { id: `command-${++this.sequence}`, kind, argv, cwd: path.resolve(cwd), requested_at: now() };
    this.event('commands.jsonl', { event: 'request', ...op });
    return op;
  }
  finish(op, result) {
    const receipt = { ...op, finished_at: now(), ...result };
    this.operations.push(receipt);
    this.event('commands.jsonl', { event: 'result', ...receipt });
    return receipt;
  }
  blocked(kind, argv, cwd, reason) {
    return this.finish(this.begin(kind, argv, cwd), { classification: 'BLOCKED', outcome: 'not_run',
      execution_observed: false, exit_code: null, signal: null, reason,
      stdout: this.stream('stdout.log', Buffer.alloc(0)), stderr: this.stream('stderr.log', Buffer.alloc(0)) });
  }
  async command(kind, argv, { cwd, timeoutMs = 30_000, maxBytes = 16 * 1024 * 1024 } = {}) {
    const op = this.begin(kind, argv, cwd);
    const chunks = { stdout: [], stderr: [] };
    const size = { stdout: 0, stderr: 0 };
    const withheld = { stdout: false, stderr: false };
    let spawned = false, error, timedOut = false, truncated = false, startedAt = null, hardKill, terminating = false;
    const child = spawn(argv[0], argv.slice(1), { cwd, env: childEnvironment(),
      shell: false, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    const kill = (signal) => {
      try { if (process.platform === 'win32') child.kill(signal); else process.kill(-child.pid, signal); } catch { /* Already exited. */ }
    };
    const terminate = () => {
      if (terminating) return;
      terminating = true; kill('SIGTERM'); hardKill = setTimeout(() => kill('SIGKILL'), 1000);
    };
    for (const channel of ['stdout', 'stderr']) child[channel].on('data', (chunk) => {
      size[channel] += chunk.length;
      if (size[channel] > maxBytes) { withheld[channel] = true; truncated = true; terminate(); return; }
      chunks[channel].push(chunk);
    });
    child.on('spawn', () => { spawned = true; startedAt = now(); });
    child.on('error', (problem) => { error = problem; });
    const timer = setTimeout(() => { timedOut = true; terminate(); }, timeoutMs);
    const [code, signal] = await new Promise((resolve) => child.on('close', (...result) => resolve(result)));
    clearTimeout(timer); clearTimeout(hardKill);
    // Withhold a truncated stream in full: any retained prefix may be part of a secret.
    const buffers = Object.fromEntries(Object.entries(chunks).map(([channel, parts]) => {
      return [channel, withheld[channel] ? Buffer.from('[OUTPUT LIMIT REACHED; entire stream withheld]\n') : Buffer.concat(parts)];
    }));
    const succeeded = spawned && code === 0 && !signal && !error && !timedOut && !truncated;
    const receipt = this.finish(op, { started_at: startedAt, execution_observed: spawned,
      classification: succeeded ? 'EXECUTED' : spawned ? 'FAILED' : 'BLOCKED',
      outcome: succeeded ? 'succeeded' : timedOut ? 'timed_out' : error ? 'spawn_error' : 'failed',
      exit_code: code, signal, timed_out: timedOut, output_truncated: truncated, timeout_ms: timeoutMs,
      ...(error ? { error: String(error) } : {}),
      stdout: { ...this.stream('stdout.log', buffers.stdout), original_bytes: size.stdout, withheld: withheld.stdout },
      stderr: { ...this.stream('stderr.log', buffers.stderr), original_bytes: size.stderr, withheld: withheld.stderr } });
    return { ...receipt, raw_stdout: buffers.stdout.toString('utf8'), raw_stderr: buffers.stderr.toString('utf8') };
  }
  seal(manifest) {
    this.json('run-manifest.json', { schema_version: 1, ...manifest,
      artifacts: [...ARTIFACTS, 'SHA256SUMS'], operations: this.operations.map(({ id, kind, classification, outcome }) => ({ id, kind, classification, outcome })) });
    const sums = readdirSync(this.dir).sort().filter((name) => name !== 'SHA256SUMS')
      .map((name) => `${sha256(readFileSync(artifactPath(this.dir, name)))}  ${name}\n`).join('');
    writeFileSync(artifactPath(this.dir, 'SHA256SUMS'), sums, { mode: 0o600 });
  }
}
