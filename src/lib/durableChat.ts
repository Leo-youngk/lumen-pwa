import { createParser } from 'eventsource-parser'
import type { ChatEvent } from './api'
type Requester=(path:string,init?:RequestInit)=>Promise<Response>
export class RunError extends Error {
  constructor(message:string,readonly code:string,readonly status:number,readonly terminal=false){super(message)}
}
async function detail(r:Response){
  const b=await r.json().catch(()=>null)
  if(!r.ok)throw new RunError(b?.error??'生成任务暂不可用。',b?.code??'run_unavailable',r.status)
  return b
}
function wait(ms:number,s?:AbortSignal){return new Promise<void>((resolve,reject)=>{
  s?.throwIfAborted();const done=()=>{s?.removeEventListener('abort',aborted);resolve()}
  const timer=setTimeout(done,ms);const aborted=()=>{clearTimeout(timer);reject(s?.reason)}
  s?.addEventListener('abort',aborted,{once:true})
})}
export function validRunId(id:unknown):id is string{return typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)}
export async function replay(request:Requester,id:string,onEvent:(e:ChatEvent)=>void,signal?:AbortSignal){
  if(!validRunId(id))throw new RunError('无效的生成标识。','invalid_run_id',400)
  let cursor=0, failures=0
  for(;;){
    signal?.throwIfAborted()
    const ctl=new AbortController()
    let timeout:ReturnType<typeof setTimeout>|undefined,reader:ReadableStreamDefaultReader<Uint8Array>|undefined
    const watch=()=>{clearTimeout(timeout);timeout=setTimeout(()=>ctl.abort(),35000)}
    try{
      watch()
      const r=await request('/api/runs/'+id+'/events?after='+cursor,{headers:{Accept:'text/event-stream'},signal:signal?AbortSignal.any([signal,ctl.signal]):ctl.signal})
      if(!r.ok)await detail(r)
      if(!r.body||!r.headers.get('Content-Type')?.startsWith('text/event-stream'))throw new RunError('恢复记录格式异常。','invalid_journal',502,true)
      let done=false
      const parser=createParser({maxBufferSize:4*1024*1024,onError(e){if(e.type==='max-buffer-size-exceeded')throw new RunError('恢复记录过大。','invalid_journal',502,true)},onEvent(frame){
        if(done)return
        const seq=Number(frame.id)
        if(!Number.isSafeInteger(seq)||seq!==cursor+1)throw new RunError('恢复记录不连续。','invalid_journal',502,true)
        let event
        try{event=JSON.parse(frame.data)}catch{throw new RunError('恢复记录无效。','invalid_journal',502,true)}
        if(!event||!['text','reasoning','research','sources','usage','error','done'].includes(event.type)||
          (event.type==='text'||event.type==='reasoning')&&typeof event.text!=='string'){
          throw new RunError('恢复记录无效。','invalid_journal',502,true)
        }
        cursor=seq;failures=0;onEvent(event)
        if(event.type==='error')throw new RunError(event.error,event.code,event.status??503,true)
        if(event.type==='done')done=true
      }})
      reader=r.body.getReader()
      const decoder=new TextDecoder()
      while(!done){const chunk=await reader.read();watch();if(chunk.done)break;parser.feed(decoder.decode(chunk.value,{stream:true}))}
      if(done)return
      throw new TypeError('incomplete stream')
    }catch(err){
      signal?.throwIfAborted()
      const fatal=err instanceof RunError?(err.terminal||err.status<500):!!(err&&typeof err==='object'&&'status' in err&&Number(err.status)>0&&Number(err.status)<500)
      if(fatal)throw err
      if(++failures>5)throw new RunError('暂时未能接回生成任务。回到会话可继续读取，不会重发问题。','transport_interrupted',503)
    }finally{clearTimeout(timeout);ctl.abort();void reader?.cancel().catch(()=>{});reader?.releaseLock()}
    await wait(Math.min(5000,500*2**(failures-1)),signal)
  }
}
export async function begin(request:Requester,body:Record<string,unknown>,onEvent:(e:ChatEvent)=>void,signal?:AbortSignal){
  const id=body.lumen_run_id
  if(!validRunId(id))throw new RunError('本次操作需要可恢复的生成标识。','invalid_run_id',400)
  signal?.throwIfAborted()
  // A detach must not cancel a submission in flight. Its only retry is read-only.
  try {await detail(await request('/api/runs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(45000)}))}
  catch(e){if(e instanceof RunError&&(e.status<500||e.code!=='acp_connection'))throw e;if(!(e instanceof TypeError||e instanceof RunError||e instanceof DOMException))throw e}
  await replay(request,id,onEvent,signal)
}
