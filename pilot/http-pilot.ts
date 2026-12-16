import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildServer } from '../src/mcp/server.js';
import { loadVault } from '../src/vault.js';

const token = process.env.VAULT_BRAIN_PILOT_TOKEN;
if (!token || token.length < 32) throw new Error('A pilot token of at least 32 characters is required');
const vaultArg = process.argv[2];
if (!vaultArg) throw new Error('An explicit disposable vault path is required');
const root = await realpath(vaultArg);
const model = await loadVault(root);
if (model.manifest.vault.name !== 'marketplace-runtime-smoke') {
  throw new Error('Pilot permits only the marketplace-runtime-smoke vault');
}
const port = Number(process.env.VAULT_BRAIN_PILOT_PORT ?? '8788');
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid port');
const digest = (s: string) => createHash('sha256').update(s).digest();
const expected = digest('Bearer ' + token);
function reply(res: ServerResponse, status: number, message: string) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ error: message }));
}
let actualPort = port;
let inFlight = 0;
async function handle(req: IncomingMessage, res: ServerResponse) {
  if (req.url !== '/mcp') return reply(res, 404, 'Not found');
  // Only permit the local listener as the Host and reject all browser cross-origin requests.
  const authority = new Set(['127.0.0.1:' + actualPort, 'localhost:' + actualPort]);
  if (!req.headers.host || !authority.has(req.headers.host) || req.headers.origin) return reply(res, 403, 'Forbidden origin or host');
  if (!timingSafeEqual(expected, digest(req.headers.authorization ?? ''))) {
    res.setHeader('WWW-Authenticate', 'Bearer');
    return reply(res, 401, 'Authentication required');
  }
  if (req.method !== 'POST') return reply(res, 405, 'POST only');
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) return reply(res, 415, 'JSON required');
  if (Number(req.headers['content-length'] ?? 0) > 65536) return reply(res, 413, 'Request too large');
  if (inFlight >= 8) return reply(res, 429, 'Busy');
  inFlight++;
  let transport: StreamableHTTPServerTransport | undefined;
  let brain: ReturnType<typeof buildServer> | undefined;
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 65536) { reply(res, 413, 'Request too large'); return; }
      chunks.push(Buffer.from(chunk));
    }
    let body: unknown;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { return reply(res, 400, 'Invalid JSON'); }
    // A new stateless SDK transport per request; no sessions or filesystem writes.
    brain = buildServer({ ...model, root: model.manifest.vault.name });
    transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await brain.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch {
    if (!res.headersSent) reply(res, 500, 'Internal failure');
    else res.end();
  } finally {
    await brain?.close();
    inFlight--;
  }
}
const server = createServer((req, res) => { void handle(req, res); });
server.requestTimeout = 10000;
server.headersTimeout = 5000;
server.listen(port, '127.0.0.1', () => {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Invalid listener');
  actualPort = address.port;
  console.log(JSON.stringify({ status: 'ready', port: actualPort, vault: model.manifest.vault.name, notes: model.notes.length }));
});
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => server.close(() => process.exit(0)));
