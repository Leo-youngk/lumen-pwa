import test from 'node:test'
import assert from 'node:assert/strict'
import { loadVault, setGrant, upsert, recall, stale, contextForTurn } from '../src/lib/personalMemory.ts'
import { memoryDestination, applyPersonalContext } from '../worker/personal-context.mjs'
import worker from '../worker/index.mjs'

const now=Date.UTC(2026,11,25)
const dest=await memoryDestination('https://models.example.org/a/v1')
const grant={scope:'profile-x',model:'m',...dest}
const blank=()=>loadVault({getItem:()=>null})
const withEntry=(v,more={},at=now)=>upsert(v,{kind:'question',topic:'背压',note:'分不清轴向合力与倾覆力矩',...more},at)
const sample=()=>setGrant(withEntry(blank()),grant)
const turn=(v,query='为什么背压过小可能泄漏？',scope='profile-x',model='m')=>recall(v,query,scope,model,now)
test('opt-in scoped to selected profile and model; unknown/corrupt records fail closed and preserved',()=>{
  assert.equal(turn(withEntry(blank())),undefined)
  assert.equal(turn(sample(),'背压','new'),undefined); assert.equal(turn(sample(),'背压','profile-x','m2'),undefined)
  assert.equal(turn(setGrant(sample(),null)),undefined)
  assert.equal(contextForTurn('背压','profile-x','m'),undefined)
  assert.throws(()=>loadVault({getItem:()=>'{"v":2,"entries":[]}'}))
})
test('two-character Chinese questions find bounded topic-specific evidence, unrelated small talk does not',()=>{
  assert.equal(turn(sample()).items[0].note,'分不清轴向合力与倾覆力矩')
  assert.equal(turn(sample(),'咖啡真好喝'),undefined)
  let v=sample()
  for(let i=0;i<9;i++) v=withEntry(v,{topic:'背压 条目'+i,note:'试'.repeat(170)+i})
  const r=turn(v);assert.ok(r.items.length>=1 && r.items.length<=3);assert.ok(Buffer.byteLength(JSON.stringify(r.items))<=1200)
})
test('dedupe, recency, contrary evidence, edit/delete, original source, no mastery score',()=>{
  const origin={conversationId:'c1',messageId:'msg1',at:now-50}
  let v=withEntry(blank(),{source:origin});v=withEntry(v,{source:origin});assert.equal(v.entries.length,1)
  v=withEntry(v,{kind:'evidence',note:'我能说明密封，但还不能独立解释倾覆。'},now+50)
  assert.equal(turn(setGrant(v,grant)).items.length,1);assert.equal(turn(setGrant(v,grant)).items[0].kind,'学习证据')
  const edited=upsert(v,{...v.entries[1],note:'重新表述'},now+100)
  assert.deepEqual(edited.entries[0].source,origin)
  assert.equal(turn({...sample(),entries:[]}),undefined)
  assert.ok(stale(sample().entries[0],now+181*86400000))
  assert.equal(recall(sample(),'背压','profile-x','m',now+181*86400000),undefined)
  assert.doesNotMatch(JSON.stringify(turn(setGrant(edited,grant))),/msg1|c1|source|score/)
})
test('private input validation, no deletion of older data to make room',()=>{
  assert.throws(()=>withEntry(blank(),{topic:'',note:'x'}))
  assert.throws(()=>withEntry(blank(),{kind:'toString'}))
  const v={...blank(),entries:Array.from({length:128},(_,i)=>({...sample().entries[0],id:String(i),topic:String(i)}))}
  assert.throws(()=>withEntry(v),/128/)
})
test('only an explicit known HTTPS destination can be pinned and its path stays private',async()=>{
  assert.equal(await memoryDestination('http://example.org/a'),null)
  assert.equal(await memoryDestination('https://example.org/a?token=testing'),null)
  assert.notDeepEqual(dest,await memoryDestination('https://models.example.org/b/v1'))
  assert.deepEqual(dest,await memoryDestination('https://models.example.org/a/v1/'))
  assert.doesNotMatch(JSON.stringify(dest),/\/a\//)
})
test('server applies recall only to last user role on approved route; no prior assistant mutation',async()=>{
  const ctx=turn(sample()), msgs=[{role:'assistant',content:'history'},{role:'user',content:'背压？'}]
  for (const bad of [{...ctx,model:'wrong'},{...ctx,fingerprint:'wrong'}, {...ctx,items:[...ctx.items,...ctx.items,...ctx.items,...ctx.items]}])
    assert.equal(await applyPersonalContext(msgs,bad,'m','https://models.example.org/a/v1'),false)
  assert.equal(msgs[1].content,'背压？')
  assert.equal(await applyPersonalContext(msgs,ctx,'m','https://models.example.org/a/v1'),true)
  assert.match(msgs[1].content,/倾覆力矩/);assert.match(msgs[1].content,/当前问题：\n背压？$/);assert.equal(msgs[0].content,'history')
})
test('real Worker handler rejects changed provider before network call and honors permission on synthetic transport',async(t)=>{
 const env={APP_ACCESS_TOKEN:'synthetic-password',OPENCODE_GO_API_KEY:'test-only',OPENCODE_GO_BASE_URL:'https://models.example.org/a/v1'}
 const call=(path,options={})=>worker.fetch(new Request('https://lumen.test'+path,options),env)
 assert.equal((await call('/api/memory-target')).status,401)
 const r=await call('/api/auth',{method:'POST',body:JSON.stringify({token:env.APP_ACCESS_TOKEN})})
 const headers={Cookie:r.headers.get('set-cookie').split(';')[0]}
 const pin=await (await call('/api/memory-target',{headers})).json();assert.deepEqual(pin,dest)
 let captured=[]
 t.mock.method(globalThis,'fetch',async(_url,o)=>{captured.push(JSON.parse(o.body));return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n')})
 const send=()=>call('/api/chat',{method:'POST',headers,body:JSON.stringify({model:'m',messages:[{role:'user',content:'背压？'}],personal_context:turn(sample())})})
 const ok=await send();await ok.text();assert.equal(captured.length,1);assert.match(captured[0].messages.at(-1).content,/倾覆力矩/)
 env.OPENCODE_GO_BASE_URL='https://new.example.org/b/v1';assert.equal((await send()).status,409);assert.equal(captured.length,1)
})

test('optional teaching cue uses this turn and a verifiable original quotation; memory is never auto-written',async()=>{
 const {parseMemoryCue}=await import('../src/lib/memoryCue.ts')
 const {memoryCueInstruction,acpMemoryBase}=await import('../worker/personal-context.mjs')
 const nonce=crypto.randomUUID(), question='我还不能解释在合力为零时的力矩。'
 const reply=(q=question,n=nonce)=>'主体回答。\n```lumen-note\n'+JSON.stringify({turn:n,kind:'question',topic:'力矩',quote:q})+'\n```'
 assert.equal(memoryCueInstruction(false),'');assert.ok(memoryCueInstruction(nonce).includes(nonce))
 assert.deepEqual(parseMemoryCue(reply(),nonce,question),{text:'主体回答。',seed:{text:question,topic:'力矩',kind:'question'}})
 assert.deepEqual(parseMemoryCue(reply('虚构的结论。'),nonce,question),{text:'主体回答。'})
 assert.deepEqual(parseMemoryCue(reply(),undefined,question),{text:reply()})
 assert.equal(parseMemoryCue(reply(),crypto.randomUUID(),question).seed,undefined)
 assert.equal(acpMemoryBase({}),null)
 assert.equal(acpMemoryBase({LUMEN_BACKEND:'antigravity',LUMEN_ACP_TOKEN:'x'.repeat(32),LUMEN_ACP_ORIGIN:'https://gateway.test'}),'https://gateway.test/lumen-antigravity')
})
