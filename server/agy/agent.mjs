// Official CLI only. No tokens are extracted, no shell is used, and client-side
// ACP file, terminal, MCP and permission capabilities are deliberately absent.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const cwd = fileURLToPath(new URL('./workspace/', import.meta.url))
export class Fault extends Error {
  constructor(code, message, status = 503) { super(message); this.code = code; this.status = status }
}
const err = () => new Fault('acp_unavailable', 'Antigravity 未能完成请求。不会切换到其他模型。')
const denied = () => new Fault('tools_disabled', '此私人答疑会话不允许调用系统工具。')
export function preflight(home) {
  if (!home || process.getuid?.() === 0) throw new Error('Use a dedicated unprivileged account and HOME')
  const config = join(home, '.gemini')
  const settings = JSON.parse(readFileSync(join(config,'antigravity-cli','settings.json'), 'utf8'))
  const deny = settings.permissions?.deny
  if (settings.useG1Credits !== false || !Array.isArray(deny) ||
      ['command','read_file','write_file','mcp','read_url','execute_url'].some(k => !deny.includes(k+'(*)'))) {
    throw new Error('Use a dedicated profile: credits off and all six tool categories denied')
  }
  if ((settings.modelProvider && settings.modelProvider !== 'antigravity') || settings.gcp?.project ||
      settings.statusLine?.command || settings.title?.command || settings.sandboxProxy || settings.customModelsConfig) {
    throw new Error('Private runtime requires a dedicated account profile without custom providers, proxies or command hooks')
  }
  if (['hooks.json','mcp_config.json','agents.json','plugins','agents','skills'].some(f => existsSync(join(config,'config',f)))) {
    throw new Error('Use a clean profile without global hooks, MCP or custom agent discovery')
  }
}
function launch(onNotice) {
  const child = spawn('agy', ['acp','--process-per-session','--sandbox','--disable-telemetry','--agent','lumen-reader'], {
    cwd, env:{ PATH:process.env.PATH, HOME:process.env.HOME, LANG:'C.UTF-8' },
    detached:process.platform !== 'win32', stdio:['pipe','pipe','ignore'],
  })
  let next = 0, buffer = '', closed = false
  const waiting = new Map()
  function killProcess(signal) {
    if (!child.pid) return
    try { if (process.platform === 'win32') child.kill(signal); else process.kill(-child.pid,signal) } catch {}
  }
  function close(error = err()) {
    if (closed) return
    closed = true
    for (const {reject} of waiting.values()) reject(error)
    waiting.clear()
    child.stdin.destroy()
    killProcess('SIGTERM')
    // Detached Linux group includes the official per-session worker.
    if (child.exitCode === null && child.signalCode === null) {
      const timer = setTimeout(() => killProcess('SIGKILL'), 750); timer.unref()
      child.once('exit', () => clearTimeout(timer))
    }
  }
  function send(msg) {
    if (closed) throw err()
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n', e => { if (e) close() })
  }
  child.on('error', () => close()); child.on('exit', () => close()); child.stdin.on('error', () => close())
  child.stdout.setEncoding('utf8'); child.stdout.on('data', data => {
    try {
      buffer += data
      if (buffer.length > 2_000_000) throw err()
      let split
      while ((split = buffer.indexOf('\n')) !== -1) {
        const raw = buffer.slice(0,split); buffer = buffer.slice(split+1)
        if (!raw.trim()) continue
        const reply = JSON.parse(raw)
        if (reply.jsonrpc !== '2.0') throw err()
        if (reply.method && reply.id !== undefined) {
          if (reply.method === 'session/request_permission') send({id:reply.id,result:{outcome:{outcome:'cancelled'}}})
          else send({id:reply.id,error:{code:-32601,message:'Capability not available'}})
        } else if (reply.method === 'session/update') onNotice(reply.params)
        else if (waiting.has(reply.id)) {
          const waiter = waiting.get(reply.id); waiting.delete(reply.id)
          if (reply.error) waiter.reject(reply.error.code === -32000
            ? new Fault('provider_auth','Antigravity 需要在其官方 CLI 登录。') : err())
          else waiter.resolve(reply.result)
        }
      }
    } catch(e) { close(e instanceof Fault ? e : err()) }
  })
  function call(method,params) { return new Promise((resolve,reject) => {
    if (closed) return reject(err())
    const id=++next; waiting.set(id,{resolve,reject}); send({id,method,params})
  }) }
  return {call,notify:(method,params) => send({method,params}),close}
}
function choices(options,id) {
  const option = options?.find(x => x.id === id && x.type === 'select')
  return (option?.options ?? []).flatMap(group => Array.isArray(group.options) ? group.options : [group])
    .filter(x => typeof x.value === 'string' && typeof x.name === 'string')
}
export function agentRuntime(connect = launch) {
  let catalog, expires=0, discovering, busy=false
  async function session(work, signal) {
    if (busy) throw new Fault('acp_busy','另一个 Lumen 会话正在使用 Antigravity。',409)
    busy=true
    let sid, rpc, grace, readyForContent=false
    let onContent=()=>{}
    try {
      signal?.throwIfAborted()
      rpc=connect(({sessionId,update}) => {
        if (sessionId !== sid || !readyForContent || !update) return
        if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') throw denied()
        if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') onContent(update.content.text)
      })
      const abort=() => {
        try { if (sid) rpc.notify('session/cancel',{sessionId:sid}) } catch {}
        if (!sid) rpc.close()
        else grace=setTimeout(() => rpc.close(),500)
      }
      signal?.addEventListener('abort',abort,{once:true})
      try {
        const result=await rpc.call('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'lumen-pwa',version:'1'}})
        if (result?.protocolVersion !== 1) throw new Fault('protocol_version','ACP 协议版本不受支持。')
        const created=await rpc.call('session/new',{cwd,mcpServers:[]})
        sid=created?.sessionId
        if (typeof sid !== 'string' || !sid.length) throw err()
        signal?.throwIfAborted()
        const modelChoices=choices(created.configOptions,'model')
        if (!modelChoices.length) throw new Fault('model_catalog','官方 ACP 没有列出模型，未使用默认替代。')
        return await work({sid,rpc,created,modelChoices,listen:fn=>{onContent=fn;readyForContent=true}})
      } finally { signal?.removeEventListener('abort',abort) }
    } finally { clearTimeout(grace); rpc?.close(); busy=false }
  }
  return {
    async models() {
      if (catalog && (Date.now()<expires || busy)) return catalog
      if (discovering) return discovering
      discovering=session(async({modelChoices,created}) => {
        catalog=modelChoices.map(({value:id,name})=>({
          id,name,runtime:'antigravity',family:'Antigravity ACP',
          ...(created.configOptions?.find(o=>o.id==='model')?.currentValue === id && choices(created.configOptions,'thought_level').length
            ? {capabilities:{reasoning:{supported:true,effort:choices(created.configOptions,'thought_level').map(o=>o.value)}}} : {}),
        }))
        expires=Date.now()+120000; return catalog
      },AbortSignal.timeout(25000)).finally(()=>{discovering=null})
      return discovering
    },
    async answer(input,write,signal) {
      return session(async({sid,rpc,created,modelChoices,listen})=>{
        const {model,reasoning_effort:effort}=input
        if (!modelChoices.some(x=>x.value===model)) throw new Fault('model_unavailable','所选模型不在官方会话的可用列表内。',422)
        let options=created.configOptions
        const set=async(configId,value)=>{
          const changed=await rpc.call('session/set_config_option',{sessionId:sid,configId,value})
          options=changed?.configOptions
          if (options?.find(x=>x.id===configId)?.currentValue !== value) throw err()
        }
        if (options.find(x=>x.id==='model').currentValue !== model) await set('model',model)
        if (effort) {
          if (!choices(options,'thought_level').some(x=>x.value===effort)) throw new Fault('effort_unavailable','当前模型不支持所选思考档位。',422)
          await set('thought_level',effort)
        }
        signal.throwIfAborted()
        let visible=false
        listen(text=>{if(typeof text==='string'&&text){write({type:'text',text});visible ||= !!text.trim()}})
        // The NEW native session has no history. Never combine native replay with
        // browser history. A prefix also makes typed slash commands ordinary data.
        const text='Lumen 的私人对话。按当前答疑要求，回答 transcript 中最后一个 user 问题。\n'+JSON.stringify({
          answerInstructions:input.system||'',transcript:input.messages.map(({role,content})=>({role,content})),
        })
        const result=await rpc.call('session/prompt',{sessionId:sid,prompt:[{type:'text',text}]})
        signal.throwIfAborted()
        if (result.stopReason!=='end_turn' || !visible) throw new Fault('acp_incomplete','上游没有完整结束回答，已保留输出。')
      },signal)
    },
  }
}
