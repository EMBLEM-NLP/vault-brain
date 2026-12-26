/* global URL:readonly, Request:readonly, Response:readonly, TextEncoder:readonly, TextDecoder:readonly */
import {DynamicWorkerExecutor} from '@cloudflare/codemode';
import {openApiMcpServer} from '@cloudflare/codemode/mcp';
import {WebStandardStreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
const routes={
 '/read/search_sections':{name:'search_sections',schema:{type:'object',additionalProperties:false,required:['query','k'],properties:{query:{type:'string',maxLength:100},k:{type:'integer',minimum:1,maximum:3}}}},
 '/read/get_note':{name:'get_note',schema:{type:'object',additionalProperties:false,required:['id'],properties:{id:{type:'string',maxLength:250}}}}
};
const spec={openapi:'3.1.0',info:{title:'Pinned synthetic TL;DW read-only fixture',version:'0.1.0'},paths:Object.fromEntries(Object.entries(routes).map(([p,t])=>[p,{post:{operationId:t.name,description:'Read fixed synthetic TL;DW fixture only',requestBody:{required:true,content:{'application/json':{schema:t.schema}}},responses:{200:{description:'Read-only real stdio MCP response envelope'}}}}]))};
const count=s=>new TextEncoder().encode(s).length;
export default {
 async fetch(req,env,ctx){
  const url=new URL(req.url);if(url.hostname!=='fixture.invalid'||url.pathname!=='/mcp'||url.search||req.headers.get('origin'))return new Response('Denied',{status:403});
  if(req.method==='POST'){
   let n=0,chunks=[];const reader=req.body?.getReader();
   if(!reader)return new Response('Invalid',{status:400});
   for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>12288){await reader.cancel();return new Response('Input limit',{status:413})}chunks.push(value)}
   const b=new Uint8Array(n);let i=0;for(const v of chunks){b.set(v,i);i+=v.length}
   try{const obj=JSON.parse(new TextDecoder().decode(b));if(Array.isArray(obj)||!obj||typeof obj!=='object')throw Error();const code=obj.params?.arguments?.code;if(typeof code==='string'&&count(code)>4096)return Response.json({jsonrpc:'2.0',id:obj.id,result:{isError:true,content:[{type:'text',text:'Source limit'}]}})}
   catch{return new Response('Invalid',{status:400})}
   req=new Request(req,{body:b});
  }
  let calls=0;
  const inner=new DynamicWorkerExecutor({loader:env.LOADER,timeout:4000,globalOutbound:null});
  const executor={async execute(code,providers,opts){try{
    if(count(code)>512*1024)return {result:null,error:'Source limit'};
    const r=await inner.execute(code,providers,opts);
    if(r.error)return {result:null,error:'Synthetic code rejected'};
    if(count(JSON.stringify(r.result??null))>16384)return {result:null,error:'Output limit'};
    return {result:r.result};
   }catch{return {result:null,error:'Synthetic code rejected'}}}};
  const request=async opts=>{
   if(++calls>8)return {ok:false,code:'QUOTA_EXCEEDED',synthetic:true};
   if(opts?.method!=='POST'||!Object.hasOwn(routes,opts.path)||Object.keys(opts.query??{}).length||Object.keys(opts.headers??{}).length||opts.rawBody!==undefined||!opts.body||typeof opts.body!=='object'||Array.isArray(opts.body)||count(JSON.stringify(opts.body))>512)return {ok:false,code:'SCOPE_DENIED',synthetic:true};
   try{
    const res=await env.BRAIN.fetch('http://fixture.invalid/read',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:routes[opts.path].name,arguments:opts.body})});
    if(!res.ok)return {ok:false,code:'SCOPE_DENIED',synthetic:true};
    return await res.json();
   }catch{return {ok:false,code:'HOST_UNAVAILABLE',synthetic:true}}
  };
  const server=openApiMcpServer({spec,executor,request,name:'tldw-code-mode-synthetic',version:'0.1.0'});
  const transport=new WebStandardStreamableHTTPServerTransport({enableJsonResponse:true});
  await server.connect(transport);
  try{return await transport.handleRequest(req)}finally{ctx.waitUntil(server.close())}
 }
};

