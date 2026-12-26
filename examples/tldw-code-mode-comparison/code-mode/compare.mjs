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
const direct=JSON.parse(readFileSync('../direct-receipt.json','utf8')),fixture=JSON.parse(readFileSync('../vault/examples/tldw-okf/fixture.json','utf8'));
const root=path.resolve('../vault'),bundle=path.resolve('../vault/examples/tldw-okf/bundle');
const bytes=v=>Buffer.byteLength(JSON.stringify(v));const sha=v=>createHash('sha256').update(v).digest('hex');
const stable=x=>x===null||typeof x!=='object'?JSON.stringify(x):Array.isArray(x)?'['+x.map(stable).join(',')+']':'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+stable(x[k])).join(',')+'}';
const key=(n,a)=>stable({name:n,arguments:a});
const allowed=new Set(direct.trace.map(x=>key(x.name,x.arguments)));
let native=0,rejected=0,traces=[];
const brain=new BrainClient({name:'tldw-code-mode-synthetic-bridge',version:'0.1.0'});
const transport=new StdioClientTransport({command:process.execPath,args:['--import','tsx',path.join(root,'src/cli.ts'),'serve',bundle],cwd:root,env:{PATH:process.env.PATH??'',HOME:process.env.HOME??''},stderr:'pipe'});
let mf,api,client;
let start=performance.now(),stages=[];
const read=async(name,code)=>{const time=performance.now();const r=await client.callTool({name,arguments:{code}});assert(!r.isError,JSON.stringify(r));const decoded=r.structuredContent??JSON.parse(r.content[0].text);stages.push({outer:name,argumentsBytes:bytes({code}),resultBytes:bytes(r),elapsedMs:performance.now()-time});return decoded};
const phase=()=>Object.fromEntries(Object.keys(fixture.files).sort().map(p=>[p,sha(readFileSync(path.join(bundle,p)))]));
try{
 assert.deepEqual(phase(),fixture.files);
 await brain.connect(transport);
 api=createServer(async(req,res)=>{
  try{
   if(req.method!=='POST'||req.url!=='/read'||native>=32){rejected++;res.statusCode=403;return res.end()}
   let n=0,ch=[];for await(const v of req){n+=v.length;if(n>1024)throw Error('body');ch.push(v)}
   const x=JSON.parse(Buffer.concat(ch).toString());if(Object.keys(x).length!==2||!allowed.has(key(x.name,x.arguments))){rejected++;res.statusCode=403;return res.end()}
   native++;const t=performance.now();const result=await brain.callTool({name:x.name,arguments:x.arguments});traces.push({...x,result,elapsedMs:performance.now()-t});res.setHeader('content-type','application/json');res.end(JSON.stringify(result));
  }catch{rejected++;res.statusCode=403;res.end()}
 });
 await new Promise((resolve,reject)=>{api.once('error',reject);api.listen(0,'127.0.0.1',resolve)});
 const output=await build({entryPoints:['worker.mjs'],bundle:true,format:'esm',platform:'browser',external:['node:*','cloudflare:*'],conditions:['workerd','worker'],write:false,logLevel:'silent'});
 const source=output.outputFiles.find(x=>x.path.endsWith('.js')||x.path==='<stdout>')?.text??output.outputFiles[0].text;
 const port=api.address().port;
 mf=new Miniflare({host:'127.0.0.1',telemetry:{enabled:false},enableDevRegistry:false,workers:[{config:{name:'fixture',compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat'],workersDev:false,previewUrls:false,manifest:{mainModule:'worker.mjs',modulesRoot:'/',modules:{'worker.mjs':{type:'esm',contents:source}}},env:{LOADER:{type:'worker-loader'},BRAIN:{type:'external',address:'127.0.0.1:'+port}}}}]});
 const endpoint=new URL('http://fixture.invalid/mcp');
 client=new Client({name:'tldw-code-mode-local-fixture',version:'0.1.0'});
 await client.connect(new StreamableHTTPClientTransport(endpoint,{fetch:(url,init)=>mf.dispatchFetch(url,init)}));
 const names=(await client.listTools()).tools.map(x=>x.name).sort();assert.deepEqual(names,['execute','search']);
 const discovery=await read('search','async () => Object.values((await codemode.spec()).paths).map(x=>x.post.operationId)');
 assert.deepEqual(discovery.sort(),['get_note','search_sections']);
 // Exact fixed synthetic workflow; use returned citation ID rather than inventing it.
 const e=fixture.expected;
 const code=`async () => { const request=(name,body)=>codemode.request({method:"POST",path:"/read/"+name,body});const hits=await request("search_sections",${JSON.stringify({query:e.search,k:3})});const parsed=hits.structuredContent??JSON.parse(hits.content[0].text);const picked=await request("get_note",{id:parsed[0].id});const guide=await request("get_note",${JSON.stringify({id:e.guideId})});const repeated=(guide.structuredContent??JSON.parse(guide.content[0].text)).sections.filter(s=>s.heading==="Review result");return [hits,picked,guide,await request("get_note",{id:${JSON.stringify(e.guideId)}+"#"+repeated[0].anchor}),await request("get_note",{id:${JSON.stringify(e.guideId)}+"#"+repeated[1].anchor}),await request("get_note",${JSON.stringify({id:e.guideId+"#"+e.missing})}),await request("get_note",{id:"not-a-real-note"}),await request("search_sections",{query:"zzyquvx-never-present",k:3})] }`;
 const compare=await read('execute',code);assert.deepEqual(compare,direct.trace.map(x=>x.result));assert.equal(native,8);
 const comparisonStages=stages.slice();
 const result=await read('execute','async () => [await codemode.request({method:"POST",path:"/write/write_note",body:{}}),await codemode.request({method:"POST",path:"/read/get_note",body:{id:"outside-allowlist"}})]');
 assert.deepEqual(result,[{ok:false,code:'SCOPE_DENIED',synthetic:true},{ok:false,code:'SCOPE_DENIED',synthetic:true}]);
 assert.equal(native,8);assert.equal(rejected,1);
 const egress=await read('execute','async () => {try {await fetch("http://fixture.invalid/egress");return false}catch{return true}}');assert.equal(egress,true);
 const quota=await read('execute','async () => {let r;for(let i=0;i<9;i++)r=await codemode.request({method:"POST",path:"/read/get_note",body:{id:"outside-allowlist"}});return r}');assert.deepEqual(quota,{ok:false,code:'QUOTA_EXCEEDED',synthetic:true});assert.equal(native,8);
 assert.deepEqual(phase(),fixture.files);
 const receipt={classification:'ACTUAL_LOCAL_CODE_MODE_WORKER_AND_REAL_SYNTHETIC_STDIO',source:direct.source,fixtureTree:direct.fixtureTree,specRevision:direct.specRevision,observedAt:new Date().toISOString(),node:process.version,codeModeVersion:'0.5.7',mcpSDK:'1.32.2',outerTools:names,innerMethods:discovery,exactPayloadParity:true,fixtureUnchanged:true,writeDenied:true,scopeDenied:true,egressBlocked:true,quotaEnforced:true,privateData:false,sourceHash:sha(source),summary:{outerCalls:comparisonStages.length,nativeCalls:native,directArgsBytes:direct.summary.argsBytes,directResultBytes:direct.summary.resultBytes,outerArgsBytes:comparisonStages.reduce((n,s)=>n+s.argumentsBytes,0),outerResultBytes:comparisonStages.reduce((n,s)=>n+s.resultBytes,0),directNativeElapsedMs:direct.summary.callElapsedMs,outerElapsedMs:comparisonStages.reduce((n,s)=>n+s.elapsedMs,0),totalRuntimeMs:performance.now()-start,notes:'One cold local protocol sample; not hosted latency or token savings. All eight full results retained, so no intentional data reduction.'},stages,traces};
 writeFileSync('../code-mode-receipt.json',JSON.stringify(receipt,null,2)+'\n');console.log(JSON.stringify({...receipt.summary,exactPayloadParity:true,fixtureUnchanged:true,egressBlocked:true,quotaEnforced:true}));
}catch(err){console.error('Synthetic Code Mode comparison failed:',String(err.message).slice(0,500));process.exitCode=1}
finally{await client?.close().catch(()=>{});await mf?.dispose().catch(()=>{});await new Promise(r=>api?api.close(r):r());await brain.close().catch(()=>{})}

