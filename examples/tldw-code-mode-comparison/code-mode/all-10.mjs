import process from 'node:process';
import {Buffer} from 'node:buffer';
import console from 'node:console';
import {URL} from 'node:url';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {createServer} from 'node:http';
import {performance} from 'node:perf_hooks';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {Client as BrainClient} from '../vault/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import {StdioClientTransport} from '../vault/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
const sourceRevision=process.env.SOURCE_REVISION;
assert(['bf4ceb05031df5a68adbbb7b74a953c765032515','9781764b1e9e53454ccab239929e46f87e8b7000'].includes(sourceRevision),'Use a documented pinned source archive');
const fixture=JSON.parse(readFileSync('../vault/examples/tldw-okf/fixture.json','utf8'));
const root=path.resolve('../vault'),bundle=path.resolve('../vault/examples/tldw-okf/bundle');
const e=fixture.expected;
const expectedNames=['search','search_with_context','search_sections','list_facets','get_note','neighbours','backlinks','related','relations','list_vaults'].sort();
const cases=[
 ['search',{query:e.search,k:3}],['search_with_context',{query:e.search,k:3}],['search_sections',{query:e.search,k:3}],
 ['list_facets',{field:'type'}],['get_note',{id:e.citation}],['neighbours',{id:e.guideId,depth:1}],
 ['backlinks',{id:e.outlinks[0]}],['related',{id:e.guideId,k:3}],['relations',{id:e.guideId}],['list_vaults',{}],
 ['get_note',{id:e.guideId+'#'+e.missing}],['get_note',{id:'not-a-real-note'}]
];
const bytes=v=>Buffer.byteLength(JSON.stringify(v));const sha=v=>createHash('sha256').update(v).digest('hex');
const stable=x=>x===null||typeof x!=='object'?JSON.stringify(x):Array.isArray(x)?'['+x.map(stable).join(',')+']':'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+stable(x[k])).join(',')+'}';
const key=(n,a)=>stable({name:n,arguments:a});
const allowed=new Set(cases.map(([name,args])=>key(name,args)));
let native=0,rejected=0,traces=[];
const brain=new BrainClient({name:'tldw-code-mode-synthetic-bridge',version:'0.1.0'});
const transport=new StdioClientTransport({command:process.execPath,args:['--import','tsx',path.join(root,'src/cli.ts'),'serve',bundle],cwd:root,env:{PATH:process.env.PATH??'',HOME:process.env.HOME??''},stderr:'pipe'});
let mf,api,client;
const stages=[];
const read=async(name,code)=>{const time=performance.now();const r=await client.callTool({name,arguments:{code}});assert(!r.isError,JSON.stringify(r));const decoded=r.structuredContent??JSON.parse(r.content[0].text);stages.push({outer:name,argumentsBytes:bytes({code}),resultBytes:bytes(r),elapsedMs:performance.now()-time});return decoded};
const phase=()=>Object.fromEntries(Object.keys(fixture.files).sort().map(p=>[p,sha(readFileSync(path.join(bundle,p)))]));
try{
 assert.deepEqual(phase(),fixture.files);
 await brain.connect(transport);
 const manifest=(await brain.listTools()).tools;
 assert.deepEqual(manifest.map(t=>t.name).sort(),expectedNames);
 const direct=[];
 for(const [name,args] of cases)direct.push(await brain.callTool({name,arguments:args}));
 assert(direct.slice(0,10).every(r=>!r.isError));assert(direct.slice(10).every(r=>r.isError));

 api=createServer(async(req,res)=>{
  try{
   if(req.method!=='POST'||req.url!=='/read'||native>=32){rejected++;res.statusCode=403;return res.end()}
   let n=0,ch=[];for await(const v of req){n+=v.length;if(n>1024)throw Error('body');ch.push(v)}
   const x=JSON.parse(Buffer.concat(ch).toString());if(Object.keys(x).length!==2||!allowed.has(key(x.name,x.arguments))){rejected++;res.statusCode=403;return res.end()}
   native++;const t=performance.now();const result=await brain.callTool({name:x.name,arguments:x.arguments});traces.push({...x,result,elapsedMs:performance.now()-t});res.setHeader('content-type','application/json');res.end(JSON.stringify(result));
  }catch{rejected++;res.statusCode=403;res.end()}
 });
 await new Promise((resolve,reject)=>{api.once('error',reject);api.listen(0,'127.0.0.1',resolve)});
 const output=await build({entryPoints:['all-worker.mjs'],define:{__NATIVE_MANIFEST__:JSON.stringify(manifest)},bundle:true,format:'esm',platform:'browser',external:['node:*','cloudflare:*'],conditions:['workerd','worker'],write:false,logLevel:'silent'});
 const source=output.outputFiles.find(x=>x.path.endsWith('.js')||x.path==='<stdout>')?.text??output.outputFiles[0].text;
 const port=api.address().port;
 mf=new Miniflare({host:'127.0.0.1',telemetry:{enabled:false},enableDevRegistry:false,workers:[{config:{name:'fixture',compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat'],workersDev:false,previewUrls:false,manifest:{mainModule:'worker.mjs',modulesRoot:'/',modules:{'worker.mjs':{type:'esm',contents:source}}},env:{LOADER:{type:'worker-loader'},BRAIN:{type:'external',address:'127.0.0.1:'+port}}}}]});
 const endpoint=new URL('http://fixture.invalid/mcp');
 client=new Client({name:'tldw-code-mode-local-fixture',version:'0.1.0'});
 await client.connect(new StreamableHTTPClientTransport(endpoint,{fetch:(url,init)=>mf.dispatchFetch(url,init)}));
 const names=(await client.listTools()).tools.map(x=>x.name).sort();assert.deepEqual(names,['execute','search']);
 const discovery=await read('search','async () => Object.values((await codemode.spec()).paths).map(x=>({name:x.post.operationId,inputSchema:x.post.requestBody.content["application/json"].schema}))');
 assert.deepEqual(discovery.sort((a,b)=>a.name.localeCompare(b.name)),manifest.map(t=>({name:t.name,inputSchema:t.inputSchema})).sort((a,b)=>a.name.localeCompare(b.name)));
 const compare=[];
 for(let i=0;i<cases.length;i+=4){
  const batch=cases.slice(i,i+4);
  const code='async () => {const out=[];for(const [name,body] of '+JSON.stringify(batch)+')out.push(await codemode.request({method:"POST",path:"/read/"+name,body}));return out}';
  compare.push(...await read('execute',code));
 }
 assert.deepEqual(compare,direct);assert.equal(native,cases.length);
 const comparisonStages=stages.slice();
 const result=await read('execute','async () => [await codemode.request({method:"POST",path:"/write/write_note",body:{}}),await codemode.request({method:"POST",path:"/read/unknown",body:{}}),await codemode.request({method:"POST",path:"/read/get_note",body:{id:"outside-allowlist"}})]');
 assert.deepEqual(result,Array(3).fill({ok:false,code:'SCOPE_DENIED',synthetic:true}));assert.equal(native,cases.length);assert.equal(rejected,1);
 const egress=await read('execute','async () => {try {await fetch("http://fixture.invalid/egress");return false}catch{return true}}');assert.equal(egress,true);
 const quota=await read('execute','async () => {let r;for(let i=0;i<9;i++)r=await codemode.request({method:"POST",path:"/read/get_note",body:{id:"outside-allowlist"}});return r}');assert.deepEqual(quota,{ok:false,code:'QUOTA_EXCEEDED',synthetic:true});assert.equal(native,cases.length);
 assert.deepEqual(phase(),fixture.files);
 // Full equality was checked before redaction. Replace only the served local root,
 // including list_vaults metadata nested in JSON-text MCP envelopes.
 const sanitize=x=>JSON.parse(JSON.stringify(x).split(bundle).join('<PINNED_SYNTHETIC_ROOT>'));
 const receipt={classification:'ACTUAL_LOCAL_CODE_MODE_WORKER_ALL_10_SYNTHETIC_READS',source:sourceRevision,fixtureTree:'f24896ad2a623feb470dcfa28a634057da95f99b',specRevision:fixture.specRevision,observedAt:new Date().toISOString(),node:process.version,codeModeVersion:'0.5.7',mcpSDK:'1.32.2',outerTools:names,manifest:discovery,exactSchemaParity:true,exactPayloadParity:true,payloadParityBeforeRedaction:true,fixtureUnchanged:true,filesSha256:phase(),writeDenied:true,unknownDenied:true,scopeDenied:true,egressBlocked:true,quotaEnforced:true,privateData:false,sourceHash:sha(source),summary:{tools:expectedNames.length,outerCalls:comparisonStages.length,nativeCalls:native,successfulReads:10,expectedErrors:2,notes:'Full equality before local root redaction. Single public synthetic fixture only.'},stages,cases,direct:sanitize(direct),worker:sanitize(compare)};
 writeFileSync('../all-10-receipt.json',JSON.stringify(receipt,null,2)+'\n');console.log(JSON.stringify({...receipt.summary,exactSchemaParity:true,exactPayloadParity:true,fixtureUnchanged:true,egressBlocked:true,quotaEnforced:true}));
}catch(err){console.error('Synthetic Code Mode comparison failed:',String(err.message).slice(0,500));process.exitCode=1}
finally{await client?.close().catch(()=>{});await mf?.dispose().catch(()=>{});await new Promise(r=>api?api.close(r):r());await brain.close().catch(()=>{})}

