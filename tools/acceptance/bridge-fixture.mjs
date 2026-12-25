/** Independent transport harness. Compiled Lumen Worker + actual Node gateway/SQLite/ACP
  adapter + isolated fake JSON-RPC peer. No real auth/account, internet, or paid calls. */
import http from 'node:http'
import {readFile} from 'node:fs/promises'
import {join,resolve,extname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Readable} from 'node:stream'
import {randomUUID,randomBytes} from 'node:crypto'
const repo=resolve(process.argv[2]);const local=p=>pathToFileURL(join(repo,p)).href
const {default:worker}=await import(local('built/worker.mjs'))
const {libraryServer}=await import(local('server/agy/service.mjs'))
const {agentRuntime}=await import(local('server/agy/agent.mjs'))
const stats={rpc:{},prompts:[],canceled:0,completed:0,api:[],untrusted:0}
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
const runtime=agentRuntime(onNotice=>{
 let aborted=false;const sid=randomUUID()
 return {async call(method,params){stats.rpc[method]=(stats.rpc[method]||0)+1
   if(method==='initialize')return {protocolVersion:1}
   if(method==='session/new')return {sessionId:sid,configOptions:[{id:'model',type:'select',currentValue:'review-fixture',options:[{name:'Local QA Model',value:'review-fixture'}]}]}
   if(method==='session/prompt'){
    const title=params.prompt[0].text.includes('第二次自主停止')?'STOP':'REJOIN';stats.prompts.push(title)
    for(const [i,t] of ['起点'+title,'，中间片段','，终点'+title+'。'].entries()){
      if(i>0)await sleep(2500)
      if(aborted)return {stopReason:'cancelled'}
      onNotice({sessionId:sid,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:t}}})
    }stats.completed++;return {stopReason:'end_turn'}
   }throw Error('not in protocol')
 },notify(m){if(m==='session/cancel'){aborted=true;stats.canceled++}},close(){aborted=true}}
})
const sideToken=randomBytes(40).toString('hex');const service=libraryServer({path:':memory:',token:sideToken,runtime,pageWaitMs:1000});await new Promise(r=>service.server.listen(0,'127.0.0.1',r))
const direct=globalThis.fetch
globalThis.fetch=(u,opts)=>{const x=new URL(u);if(x.origin==='https://local-fixture.invalid')return direct('http://127.0.0.1:'+service.server.address().port+x.pathname+x.search,opts);stats.untrusted++;throw Error('no external access in fixture')}
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.webmanifest':'application/manifest+json','.woff2':'font/woff2','.png':'image/png'}
const kv=new Map()
const env={APP_ACCESS_TOKEN:'isolated-review',LUMEN_BACKEND:'antigravity',LUMEN_ACP_ORIGIN:'https://local-fixture.invalid',LUMEN_ACP_TOKEN:sideToken,CONVERSATIONS:{get:k=>kv.get(k),put:(k,v)=>kv.set(k,v)},ASSETS:{fetch:async r=>{const p=new URL(r.url).pathname;const f=resolve(repo+'/built/public','.'+(p==='/'?'/index.html':p));if(!f.startsWith(repo+'/built/public/'))return new Response('',{status:403});try{return new Response(await readFile(f),{headers:{'Content-Type':types[extname(f)]||'application/octet-stream'}})}catch{return new Response(null,{status:404})}}}}
const host=http.createServer(async(req,res)=>{
 try{if(req.url==='/qa-stats'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(stats))}
 if(req.url.startsWith('/api/'))stats.api.push([req.method,req.url]);const request=new Request('http://'+req.headers.host+req.url,{method:req.method,headers:req.headers,...(['GET','HEAD'].includes(req.method)?{}:{body:Readable.toWeb(req),duplex:'half'})})
 const x=await worker.fetch(request,env);res.writeHead(x.status,Object.fromEntries(x.headers));if(!x.body)return res.end();Readable.fromWeb(x.body).pipe(res)
 }catch{res.writeHead(500);res.end()}
});host.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+host.address().port))
