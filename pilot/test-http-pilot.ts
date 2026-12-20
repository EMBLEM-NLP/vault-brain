import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

// The default fixture is synthetic and disposable. Never point this test at a private vault.
const temporary = !process.argv[2] ? await mkdtemp(path.join(tmpdir(), 'vault-brain-pilot-')) : undefined;
const vault = process.argv[2] ?? temporary!;
if (temporary) {
  await mkdir(path.join(vault, '.brain'));
  await writeFile(path.join(vault, '.brain', 'manifest.yaml'), [
    'spec_version: 1', 'vault:', '  name: marketplace-runtime-smoke',
    'links: { style: wikilink, resolution: path-qualified, id_field: slug }',
    'taxonomy: { folders: { unused/: reference } }',
    'frontmatter: { all: [type, slug] }',
    'retrieval: { chunk: by-heading }', '',
  ].join('\n'));
  await writeFile(path.join(vault,'skilldepot-terms.md'), [
    '---','type: reference','slug: skilldepot-terms','title: Synthetic pricing fixture','---',
    '## Revenue split','90% creator share (synthetic test datum, not a real claim).','',
  ].join('\n'));
  await writeFile(path.join(vault,'agentalley-terms.md'), [
    '---','type: reference','slug: agentalley-terms','title: Synthetic linked terms','---',
    '## Approved credits','[[agentalley-creator]]','',
  ].join('\n'));
  await writeFile(path.join(vault,'agentalley-creator.md'), [
    '---','type: reference','slug: agentalley-creator','title: Synthetic linked creator','---',
    '## Terms','Synthetic text.','',
  ].join('\n'));
}
const token = randomBytes(32).toString('hex');
const child = spawn(process.execPath, ['--import', 'tsx', 'pilot/http-pilot.ts', vault], {
  env: { ...process.env, VAULT_BRAIN_PILOT_TOKEN: token, VAULT_BRAIN_PILOT_PORT: '0' },
  stdio: ['ignore', 'pipe', 'pipe']
});
child.stderr.resume();
const lines = createInterface({ input: child.stdout });
const result: Record<string, unknown> = {};
try {
  const line = await Promise.race([once(lines, 'line').then(([s]) => String(s)), once(child, 'exit').then(([c]) => { throw new Error('Server exited: ' + c); }), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Startup timeout')), 10000).unref())]);
  const ready = JSON.parse(line);
  const url = new URL('http://127.0.0.1:' + ready.port + '/mcp');
  const request = (headers: Record<string, string>) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' });
  assert.equal((await request({})).status, 401);
  assert.equal((await request({authorization:'Bearer wrong'})).status, 401);
  assert.equal((await request({authorization:'Bearer '+token,origin:'https://untrusted.example'})).status, 403);
  assert.equal((await fetch(url,{method:'GET',headers:{authorization:'Bearer '+token}})).status,405);
  assert.equal((await fetch(url,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'text/plain'},body:'{}'})).status,415);
  assert.equal((await fetch(url,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:'x'.repeat(65537)})).status,413);
  result.methodRejected = 405; result.mediaTypeRejected = 415; result.oversizedRejected = 413;
  result.unauthorized = 401; result.wrongToken = 401; result.crossOrigin = 403;
  const c = new Client({ name:'vault-brain-http-pilot-test', version:'1.0.0' });
  await c.connect(new StreamableHTTPClientTransport(url, {requestInit:{headers:{authorization:'Bearer '+token}}}));
  try {
    const names = (await c.listTools()).tools.map(t=>t.name).sort();
    assert.deepEqual(names,['backlinks','get_note','list_facets','list_vaults','neighbours','related','relations','search','search_sections','search_with_context']);
    result.tools = names;
    const call = async(name:string,args:Record<string, unknown>)=>{
      const r = await c.callTool({name,arguments:args});
      assert.ok(!r.isError);
      return JSON.parse((r.content as Array<{text:string}>)[0].text);
    };
    const vaults = await call('list_vaults',{});
    assert.equal(vaults[0].root,'marketplace-runtime-smoke');
    result.hostPathRedacted = true;
    const hits = await call('search_sections',{query:'Revenue split',k:3});
    assert.equal(hits[0].id,'skilldepot-terms#revenue-split');
    const passage = await call('get_note',{id:hits[0].id});
    assert.ok(passage.body.includes('90% creator share'));
    const neighbours = await call('neighbours',{id:'agentalley-terms',depth:1});
    assert.ok(neighbours.some((n:{id:string})=>n.id==='agentalley-creator'));
    const denial = await c.callTool({name:'write_note',arguments:{}});
    assert.equal(denial.isError,true);
    Object.assign(result,{search:'pass',citation:'pass',graph:'pass',writeDenied:true});
  } finally { await c.close(); }
  console.log(JSON.stringify({status:'pass',...result},null,2));
} finally { child.kill('SIGTERM'); lines.close(); if (child.exitCode === null && child.signalCode === null) await once(child,'exit').catch(()=>{}); if (temporary) await rm(temporary,{recursive:true,force:true}); }
