import process from 'node:process';
import {Buffer} from 'node:buffer';
import console from 'node:console';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
const fixture=JSON.parse(readFileSync('examples/tldw-okf/fixture.json','utf8')),bundle=path.resolve('examples/tldw-okf/bundle'),e=fixture.expected;
const sha=v=>createHash('sha256').update(v).digest('hex');
const bytes=v=>Buffer.byteLength(JSON.stringify(v));
const checkFiles=()=>Object.fromEntries(Object.keys(fixture.files).sort().map(p=>[p,sha(readFileSync(path.join(bundle,p)))]));
assert.deepEqual(checkFiles(),fixture.files);
const transport=new StdioClientTransport({command:process.execPath,args:['--import','tsx',path.resolve('src/cli.ts'),'serve',bundle],cwd:process.cwd(),env:{PATH:process.env.PATH??'',HOME:process.env.HOME??''},stderr:'pipe'});
const client=new Client({name:'tldw-local-synthetic-direct',version:'0.1.0'});
const traces=[];
const parse=r=>r.structuredContent??JSON.parse(r.content.find(x=>x.type==='text').text);
async function call(name,args,expectedError){
 const t=performance.now(),r=await client.callTool({name,arguments:args}),ms=Math.round((performance.now()-t)*1000)/1000;
 assert.equal(Boolean(r.isError),Boolean(expectedError));const v=parse(r);
 if(expectedError)assert.equal(v.code,expectedError);
 traces.push({name,arguments:args,result:r,decoded:v,elapsedMs:ms,argsBytes:bytes(args),resultBytes:bytes(r)});
 return v;
}
try{
 await client.connect(transport);
 const manifest=await client.listTools();assert.ok(!manifest.tools.some(t=>t.name==='write_note'));
 const list=await call('list_vaults',{});assert.equal(list.length,1);assert.equal(list[0].notes,e.conceptCount);
 const hits=await call('search_sections',{query:e.search,k:3});assert.equal(hits[0]?.id,e.citation);
 const selected=await call('get_note',{id:hits[0].id});assert.equal(selected.heading,e.heading);assert.ok(selected.body.includes(e.text));
 const guide=await call('get_note',{id:e.guideId});assert.deepEqual(guide.outlinks,e.outlinks);
 const repeated=guide.sections.filter(s=>s.heading==='Review result');assert.deepEqual(repeated.map(s=>s.anchor),e.ambiguous);
 const a=await call('get_note',{id:e.guideId+'#'+e.ambiguous[0]});
 const b=await call('get_note',{id:e.guideId+'#'+e.ambiguous[1]});
 assert.notEqual(a.body,b.body);
 await call('get_note',{id:e.guideId+'#'+e.missing},'ANCHOR_NOT_FOUND');
 await call('get_note',{id:'not-a-real-note'},'NOTE_NOT_FOUND');
 const missing=await call('search_sections',{query:'zzyquvx-never-present',k:3});assert.equal(missing.length,0);
 assert.deepEqual(checkFiles(),fixture.files);
 // Never include local root paths in shareable fixture records. Identity read is
 // counted separately from the evidence comparison.
 const compare=traces.filter(t=>t.name!=='list_vaults');
 const record={classification:'ACTUAL_SYNTHETIC_DIRECT_STDIO',source:'bf4ceb05031df5a68adbbb7b74a953c765032515',fixtureTree:'f24896ad2a623feb470dcfa28a634057da95f99b',specRevision:fixture.specRevision,observedAt:new Date().toISOString(),node:process.version,tools:manifest.tools.map(t=>t.name).sort(),filesSha256:checkFiles(),successfulCitation:e.citation,repeatAnchors:e.ambiguous,denials:{writeToolAbsent:true},trace:compare,summary:{nativeCalls:compare.length,identityCalls:traces.length-compare.length,argsBytes:compare.reduce((n,x)=>n+x.argsBytes,0),resultBytes:compare.reduce((n,x)=>n+x.resultBytes,0),callElapsedMs:compare.reduce((n,x)=>n+x.elapsedMs,0),fixtureUnchanged:true,privateData:false}};
 writeFileSync('../direct-receipt.json',JSON.stringify(record,null,2)+'\n');
 console.log(JSON.stringify({...record.summary,tools:record.tools,successfulCitation:record.successfulCitation,repeatAnchors:record.repeatAnchors}));
}finally{await client.close()}

