import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {withAnswerPolicy} from '../worker/answer-policy.mjs'
async function load(name){const result=await build({entryPoints:['src/lib/'+name+'.ts'],bundle:true,platform:'node',format:'esm',write:false});return import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'))}
const {attachContinuity}=await load('requestContext')
const {mayUseRuntime,lastPending,terminalFailure}=await load('pendingRun')
const {estimateTokens}=await load('contextPlan')
const {asSources,sourceLink,sourceNote,findSources}=await load('scholarlySources')
test('approved context survives providers that drop assistant prefixes and is included once',()=>{
 const input=[{role:'assistant',content:'older remaining reply'},{role:'user',content:'followup'},{role:'assistant',content:'newer'},{role:'user',content:'latest'}]
 const output=attachContinuity(input,'earlier approved context')
 assert.equal(output[0].role,'user');assert.ok(output[0].content.endsWith('followup'));assert.equal(output.at(-1).content,'latest')
 assert.match(output[0].content,/older remaining reply/);assert.equal(JSON.stringify(output).split('earlier approved context').length,2);assert.equal(input[1].content,'followup');assert.equal(attachContinuity(input),input)
})
test('localized context estimates do not count four Chinese characters as one token',()=>{assert.ok(estimateTokens('用户反馈')>=4);assert.ok(estimateTokens('abcd')<estimateTokens('用户反馈'));assert.equal(estimateTokens(''),0)})
test('recovery is provider-scoped and only latest incomplete assistant with journal UUID is eligible',()=>{
 const c={inferenceRuntime:'antigravity',messages:[{id:'a',role:'assistant',incomplete:true,durableRunId:'1ab7f498-944c-4a78-96be-edfd5bed311e'}]}
 assert.equal(lastPending(c).id,'a');assert.equal(lastPending({...c,inferenceRuntime:undefined}),undefined);assert.equal(lastPending({...c,messages:[...c.messages,{role:'user'}]}),undefined)
 assert.equal(mayUseRuntime(c,true),true);assert.equal(mayUseRuntime(c,false),false);assert.equal(mayUseRuntime({...c,inferenceRuntime:undefined},true),false)
 assert.equal(terminalFailure({code:'transport_interrupted',status:503}),false);assert.equal(terminalFailure({terminal:true,status:503}),true)
})
test('article evidence remains candidate metadata / no hidden transfer on draft selection',async()=>{
 const x={title:['<i>Covert retrieval</i>'],DOI:'10.1037/e520602012-354',author:[{family:'Jones'}],published:{'date-parts':[[2012]]}}
 const rows=asSources({message:{items:[x,x,{title:['bad'],DOI:'not numeric'}]}})
 assert.equal(rows.length,1);assert.equal(rows[0].title,'Covert retrieval');assert.match(sourceNote(rows[0]),/未读取或核验全文/);assert.equal(sourceLink(rows[0].doi),'https://doi.org/10.1037/e520602012-354')
 await assert.rejects(findSources('',new AbortController().signal));assert.match(withAnswerPolicy('自定义原文'),/自定义原文/)
})

test('interactive experiments fork independently and deletion touches only that conversation',async()=>{
 const {branchSurfaces,forgetSurfaces}=await load('interactiveHistory')
 const data=new Map([['iui:old:a:1','{"phase":0.42}'],['token','untouched']])
 const store={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}
 branchSurfaces('old','fork',[['a','new']],store)
 data.set('iui:fork:new:1','{"phase":0.8}'); assert.equal(data.get('iui:old:a:1'),'{"phase":0.42}')
 forgetSurfaces('old',['a'],store); assert.equal(data.get('iui:old:a:1'),undefined); assert.equal(data.get('iui:fork:new:1'),'{"phase":0.8}');assert.equal(data.get('token'),'untouched')
})
