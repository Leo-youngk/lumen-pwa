import assert from 'node:assert/strict'
import {test} from 'node:test'
import {DatabaseSync} from 'node:sqlite'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {build} from 'esbuild'
import worker from '../worker/index.mjs'
import {libraryServer} from '../server/agy/service.mjs'
import {agentRuntime} from '../server/agy/agent.mjs'
const compiled=await build({entryPoints:['src/lib/api.ts'],bundle:true,format:'esm',platform:'node',write:false})
const {LumenClient}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].text).toString('base64'))
const token='fixture-only-not-used-outside-this-test'
const delay=ms=>new Promise(r=>setTimeout(r,ms))
async function make(t,runtime,dbPath=':memory:'){
  const instance=libraryServer({path:dbPath,token,runtime,pageWaitMs:18})
  await new Promise(r=>instance.server.listen(0,'127.0.0.1',r))
  t.after(()=>instance.close())
  return 'http://127.0.0.1:'+instance.server.address().port
}
function nativeFixture(){
  const calls=[],configs=[{id:'model',type:'select',currentValue:'fixture',options:[{name:'Test Fixture',value:'fixture'}]}]
  let counter=0
  return {calls,runtime:agentRuntime(notice=>{
    const sid='test-native-'+(++counter)
    return {async call(method,params){
      calls.push({method,sid,params})
      if(method==='initialize')return {protocolVersion:1}
      if(method==='session/new')return {sessionId:sid,configOptions:configs}
      if(method==='session/prompt'){
        await delay(20);notice({sessionId:sid,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'中文'}}})
        await delay(60);notice({sessionId:sid,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'收尾'}}});return {stopReason:'end_turn'}
      }
      assert.fail(method)
    },notify:()=>{},close:()=>{}}
  })}
}
test('real loopback + SQLite + Worker + actual Lumen client: detach, reopen read-only, idempotency & conflict',async t=>{
  const fixture=nativeFixture()
  const dir=await mkdtemp(join(tmpdir(),'lumen-runs-'));t.after(()=>rm(dir,{recursive:true,force:true}))
  const origin=await make(t,fixture.runtime,join(dir,'journal.db')),http=globalThis.fetch
  const env={APP_ACCESS_TOKEN:'testaccess',LUMEN_BACKEND:'antigravity',LUMEN_ACP_ORIGIN:'https://private-gateway.example',LUMEN_ACP_TOKEN:token}
  const auth=await worker.fetch(new Request('https://lumen.example/api/auth',{method:'POST',body:JSON.stringify({token:env.APP_ACCESS_TOKEN})}),env)
  const cookie=auth.headers.get('Set-Cookie').split(';')[0]
  let posts=0
  t.mock.method(globalThis,'fetch',async(url,init={})=>{
    const u=new URL(url,'https://lumen.example')
    if(u.hostname==='private-gateway.example')return http(origin+u.pathname+u.search,init)
    if(u.pathname==='/api/runs'&&init.method==='POST')posts++
    return worker.fetch(new Request(u,{...init,headers:{...init.headers,Cookie:cookie}}),env)
  })
  const id=crypto.randomUUID(),body={lumen_run_id:id,session_id:'conversation-1',model:'fixture',messages:[{role:'user',content:'测试问题'}]}
  const a=new LumenClient();assert.equal((await a.models())[0].id,'fixture');assert.equal(a.supportsDurableRuns,true)
  const ctrl=new AbortController()
  await assert.rejects(a.chat(body,e=>{if(e.type==='text'){ctrl.abort()}},ctrl.signal),{name:'AbortError'})
  const b=new LumenClient();await b.models()
  let text='';await b.resumeRun(id,e=>{if(e.type==='text')text+=e.text});assert.equal(text,'中文收尾');assert.equal(posts,1)
  await b.chat(body,()=>{});assert.equal(fixture.calls.filter(x=>x.method==='session/prompt').length,1)
  await assert.rejects(b.chat({...body,messages:[{role:'user',content:'other'}]},()=>{}),{code:'id_conflict'})
  const refused=await http(origin+'/models');assert.equal(refused.status,401)
  const stale=await worker.fetch(new Request('https://lumen.example/api/chat',{method:'POST',headers:{Cookie:cookie}}),env)
  assert.equal(stale.status,409)
  const unauthorized=await worker.fetch(new Request('https://lumen.example/api/runs/'+id+'/events'),env);assert.equal(unauthorized.status,401)
  const order=await worker.fetch(new Request('https://lumen.example/api/runs',{method:'POST',headers:{Cookie:cookie,Origin:'https://another.example'}}),env);assert.equal(order.status,403)
})
test('explicit stop calls native cancellation and never bills a second prompt; cancel may overtake POST',async t=>{
  let count=0;const reached=Promise.withResolvers(),canceled=Promise.withResolvers()
  const origin=await make(t,{models:async()=>[],answer:async(input,write,signal)=>{
    count++;write({type:'text',text:'部分'});reached.resolve();await new Promise((_,reject)=>signal.addEventListener('abort',()=>{canceled.resolve();reject(signal.reason)},{once:true}))
  }})
  const send=(path,body,method=body?'POST':'GET')=>fetch(origin+path,{method,headers:{Authorization:'Bearer '+token},body:body&&JSON.stringify(body)})
  const body={id:crypto.randomUUID(),session_id:'conversation',model:'fixture',messages:[{role:'user',content:'问题'}],system:''}
  assert.equal((await send('/runs',body)).status,202);await reached.promise
  await send('/runs/'+body.id+'/cancel',null,'POST');await canceled.promise
  const journal=await (await send('/runs/'+body.id+'/events')).json()
  assert.equal(journal.status,'canceled');assert.deepEqual(journal.events.map(x=>x.event.type),['text','error','done'])
  assert.equal(journal.events[1].event.code,'run_canceled')
  const id=crypto.randomUUID();await send('/runs/'+id+'/cancel',null,'POST')
  assert.equal((await send('/runs',{...body,id})).status,409);assert.equal(count,1)
})
test('process restart converts orphaned task to interrupted, keeping partial bytes and no upstream call',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'lumen-restart-'));t.after(()=>rm(dir,{recursive:true,force:true}))
  const path=join(dir,'journal.db'), id=crypto.randomUUID()
  // Seed only isolated schema/previous committed non-terminal event, equivalent
  // to losing the process after commit and before the next byte.
  const first=libraryServer({path,token,runtime:{}});await new Promise(r=>first.server.listen(0,'127.0.0.1',r));await first.close()
  const db=new DatabaseSync(path);db.prepare('INSERT INTO runs VALUES(?,?,?,?,?)').run(id,'c','d','running',Date.now())
  db.prepare('INSERT INTO events VALUES(?,?,?)').run(id,1,JSON.stringify({type:'text',text:'first'}));db.close()
  const origin=await make(t,{},path)
  const journal=await (await fetch(origin+'/runs/'+id+'/events?after=1',{headers:{Authorization:'Bearer '+token}})).json()
  assert.equal(journal.status,'interrupted');assert.equal(journal.events[0].event.code,'run_interrupted');assert.equal(journal.events[0].seq,2)
})
test('ACP adapter sends isolated transcript once, ignores other sessions, sets confirmed model, cancels native turn',async()=>{
  const calls=[],stopSeen=Promise.withResolvers(),entered=Promise.withResolvers()
  let instance=0
  const native=agentRuntime(notice=>{
    const sid='session-'+(++instance), stopped=Promise.withResolvers()
    const choices=currentValue=>[{id:'model',type:'select',currentValue,options:[{value:'a',name:'A'},{value:'b',name:'B'}]}]
    return{
      async call(method,p){
        calls.push({method,p,sid})
        if(method==='initialize')return{protocolVersion:1}
        if(method==='session/new')return {sessionId:sid,configOptions:choices('a')}
        if(method==='session/set_config_option')return {configOptions:choices(p.value)}
        if(method==='session/prompt'){
          notice({sessionId:'another-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'wrong'}}})
          notice({sessionId:sid,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'right'}}})
          entered.resolve();if(instance===1)await stopped.promise;return{stopReason:'end_turn'}
        }
        assert.fail(method)
      },
      notify(method,p){assert.equal(method,'session/cancel');assert.equal(p.sessionId,sid);stopped.resolve();stopSeen.resolve()},
      close(){stopped.resolve()},
    }
  })
  const payload={model:'b',messages:[{role:'user',content:'PREVIOUS'},{role:'assistant',content:'MIDDLE'},{role:'user',content:'CURRENT',reasoning_content:'PRIVATE_TEST_ONLY'}],system:''}
  let text='';const ctrl=new AbortController()
  const pending=native.answer(payload,e=>text+=e.text,ctrl.signal);await entered.promise;ctrl.abort();await stopSeen.promise;await assert.rejects(pending)
  assert.equal(text,'right')
  await native.answer(payload,()=>{},new AbortController().signal)
  const prompts=calls.filter(c=>c.method==='session/prompt')
  assert.equal(prompts.length,2);assert.notEqual(prompts[0].sid,prompts[1].sid)
  for(const c of prompts){assert.equal(c.p.prompt[0].text.split('PREVIOUS').length,2);assert.doesNotMatch(c.p.prompt[0].text,/PRIVATE_TEST_ONLY/)}
  assert.equal(calls.filter(c=>c.method==='session/set_config_option').length,2)
})
test('same-process second journal writer rejected while owner active',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'lumen-owner-'));t.after(()=>rm(dir,{recursive:true,force:true}))
  const path=join(dir,'journal.db');await make(t,{},path)
  assert.throws(()=>libraryServer({path,token,runtime:{}}),/Another journal owner/)
})
