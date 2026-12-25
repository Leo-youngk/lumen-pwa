// Official CLI only. No tokens are extracted, no shell or local file access is allowed.
// Only Lumen's dedicated read-only public web research MCP tools may run when enabled.
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const cwd = fileURLToPath(new URL('./workspace/', import.meta.url))
const webMcpPath = fileURLToPath(new URL('./web-mcp.mjs', import.meta.url))
const ALLOWED_TOOL_RE = /(?:^|__|\/|:)(?:lumen_)?(?:web_search|academic_search|web_fetch)$/i

export class Fault extends Error {
  constructor(code, message, status = 503) { super(message); this.code = code; this.status = status }
}
const err = () => new Fault('acp_unavailable', 'Antigravity 未能完成请求。不会切换到其他模型。')
const denied = () => new Fault('tools_disabled', '此私人答疑会话仅允许使用只读公开联网检索工具，禁止调用系统工具。')

export function isAllowedLumenMcpTool(candidate) {
  if (typeof candidate !== 'string' || !candidate.trim()) return false
  return ALLOWED_TOOL_RE.test(candidate.trim())
}

export function preflight(home) {
  if (!home || process.getuid?.() === 0) throw new Error('Use a dedicated unprivileged account and HOME')
  const config = join(home, '.gemini')
  const settings = JSON.parse(readFileSync(join(config, 'antigravity-cli', 'settings.json'), 'utf8'))
  const deny = settings.permissions?.deny
  if (settings.useG1Credits !== false || !Array.isArray(deny) ||
      ['command', 'read_file', 'write_file', 'read_url', 'execute_url'].some(k => !deny.includes(k + '(*)'))) {
    throw new Error('Use a dedicated profile: credits off and local shell/file/raw-url tool categories denied')
  }
  if ((settings.modelProvider && settings.modelProvider !== 'antigravity') || settings.gcp?.project ||
      settings.statusLine?.command || settings.title?.command || settings.sandboxProxy || settings.customModelsConfig) {
    throw new Error('Private runtime requires a dedicated account profile without custom providers, proxies or command hooks')
  }
  if (['hooks.json', 'mcp_config.json', 'agents.json', 'plugins', 'agents', 'skills'].some(f => existsSync(join(config, 'config', f)))) {
    throw new Error('Use a clean profile without global hooks, MCP or custom agent discovery')
  }
}

function mcpEnvList(priorSources) {
  const keys = [
    'ANYSEARCH_API_KEY', 'OPENALEX_API_KEY', 'KEENABLE_API_KEY',
    'PARALLEL_API_KEY', 'EXA_API_KEY', 'JINA_API_KEY',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
  ]
  const out = []
  for (const name of keys) {
    if (process.env[name]) out.push({ name, value: process.env[name] })
  }
  if (Array.isArray(priorSources) && priorSources.length) {
    out.push({ name: 'LUMEN_PRIOR_SOURCES', value: JSON.stringify(priorSources.slice(0, 16)) })
  }
  return out
}

function permissionToolName(params) {
  const tc = params?.toolCall
  return String(
    tc?.title || tc?.name || tc?.rawInput?.name || tc?.toolName || params?.toolName || '',
  )
}

function launch(onNotice, { allowWebMcp = false } = {}) {
  const child = spawn(process.env.LUMEN_AGY_BIN || 'agy', ['acp', '--process-per-session', '--sandbox', '--disable-telemetry', '--agent', 'lumen-reader'], {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      LANG: 'C.UTF-8',
      ...(process.env.HTTP_PROXY ? { HTTP_PROXY: process.env.HTTP_PROXY } : {}),
      ...(process.env.HTTPS_PROXY ? { HTTPS_PROXY: process.env.HTTPS_PROXY } : {}),
      ...(process.env.NO_PROXY ? { NO_PROXY: process.env.NO_PROXY } : {}),
    },
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  let next = 0, buffer = '', closed = false
  const waiting = new Map()
  function killProcess(signal) {
    if (!child.pid) return
    try { if (process.platform === 'win32') child.kill(signal); else process.kill(-child.pid, signal) } catch {}
  }
  function close(error = err()) {
    if (closed) return
    closed = true
    for (const { reject } of waiting.values()) reject(error)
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
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n', e => { if (e) close() })
  }
  child.on('error', () => close()); child.on('exit', () => close()); child.stdin.on('error', () => close())
  child.stdout.setEncoding('utf8'); child.stdout.on('data', data => {
    try {
      buffer += data
      if (buffer.length > 4_000_000) throw err()
      let split
      while ((split = buffer.indexOf('\n')) !== -1) {
        const raw = buffer.slice(0, split); buffer = buffer.slice(split + 1)
        if (!raw.trim()) continue
        const reply = JSON.parse(raw)
        if (reply.jsonrpc !== '2.0') throw err()
        if (reply.method && reply.id !== undefined) {
          if (reply.method === 'session/request_permission') {
            const toolLabel = permissionToolName(reply.params)
            const allowOption = allowWebMcp && isAllowedLumenMcpTool(toolLabel)
              ? reply.params?.options?.find(o => o.kind === 'allow_once' || o.kind === 'allow_always')
              : null
            if (allowOption?.optionId) {
              send({ id: reply.id, result: { outcome: { outcome: 'selected', optionId: allowOption.optionId } } })
            } else {
              send({ id: reply.id, result: { outcome: { outcome: 'cancelled' } } })
            }
          } else {
            send({ id: reply.id, error: { code: -32601, message: 'Capability not available' } })
          }
        } else if (reply.method === 'session/update') onNotice(reply.params)
        else if (waiting.has(reply.id)) {
          const waiter = waiting.get(reply.id); waiting.delete(reply.id)
          if (reply.error) waiter.reject(reply.error.code === -32000
            ? new Fault('provider_auth', 'Antigravity 需要在其官方 CLI 登录。') : err())
          else waiter.resolve(reply.result)
        }
      }
    } catch (e) { close(e instanceof Fault ? e : err()) }
  })
  function call(method, params) {
    return new Promise((resolve, reject) => {
      if (closed) return reject(err())
      const id = ++next; waiting.set(id, { resolve, reject }); send({ id, method, params })
    })
  }
  return { call, notify: (method, params) => send({ method, params }), close }
}

function choices(options, id) {
  const option = options?.find(x => x.id === id && x.type === 'select')
  return (option?.options ?? []).flatMap(group => Array.isArray(group.options) ? group.options : [group])
    .filter(x => typeof x.value === 'string' && typeof x.name === 'string')
}

function inferEffortMap(created) {
  const map = new Map()
  const available = created?.models?.availableModels
  if (Array.isArray(available)) {
    for (const item of available) {
      const id = item?.modelId
      if (typeof id !== 'string') continue
      const match = /^(.+)-(minimal|low|medium|high|xhigh|max)$/.exec(id)
      if (!match) continue
      const [, base, level] = match
      const levels = map.get(base) ?? []
      if (!levels.includes(level)) levels.push(level)
      map.set(base, levels)
    }
  }
  return map
}

function extractMcpSources(update) {
  const metaSources = update?._meta?.lumen?.sources ?? update?.rawOutput?._meta?.lumen?.sources
  if (Array.isArray(metaSources)) return metaSources
  const contentText = Array.isArray(update?.content)
    ? update.content.map(c => c?.content?.text || c?.text || '').join('\n')
    : typeof update?.rawOutput === 'string' ? update.rawOutput : ''
  if (!contentText) return null
  try {
    const firstLine = contentText.split('\n')[0]
    const parsed = JSON.parse(firstLine)
    const rows = parsed?.results || parsed?.papers
    if (Array.isArray(rows)) {
      return rows.filter(r => r?.url).map((r, i) => ({
        id: r.source_id || i + 1,
        url: r.url,
        domain: r.domain || '',
        title: r.title || r.url,
        kind: parsed.papers ? 'academic' : (r.kind || 'web'),
        status: parsed.papers ? (r.abstract ? 'abstract_only' : 'metadata_only') : 'searched',
        snippet: (r.snippet || r.abstract || '').slice(0, 320),
      }))
    }
    if (parsed?.url && parsed?.access_status) {
      return [{
        id: parsed.source_id || 1,
        url: parsed.url,
        domain: '',
        title: parsed.title || parsed.url,
        kind: parsed.kind || 'web',
        status: parsed.access_status,
      }]
    }
  } catch {}
  return null
}

export function agentRuntime(connect = launch) {
  let catalog, expires = 0, discovering, busy = false
  async function session(work, signal, { mcpServers = [], allowWebMcp = false } = {}) {
    if (busy) throw new Fault('acp_busy', '另一个 Lumen 会话正在使用 Antigravity。', 409)
    busy = true
    let sid, rpc, grace, readyForContent = false
    let onEvent = () => {}
    const seenTools = new Map()
    const mergedSources = new Map()
    let researchRound = 0
    try {
      signal?.throwIfAborted()
      rpc = connect(({ sessionId, update }) => {
        if (sessionId !== sid || !readyForContent || !update) return
        if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
          const callId = update.toolCallId || 'tc'
          const rawName = update.title || update.name || seenTools.get(callId)?.rawName || ''
          if (!allowWebMcp || (rawName && !isAllowedLumenMcpTool(rawName))) throw denied()
          const bareTool = rawName.replace(/^.*?(?:__|\/|:)/, '').replace(/^lumen_/, '')
          const prev = seenTools.get(callId)
          if (!prev) {
            researchRound += 1
            seenTools.set(callId, { rawName, bareTool, round: researchRound })
            const rawInput = update.rawInput ?? {}
            onEvent({
              type: 'research',
              phase: 'start',
              round: researchRound,
              calls: [{
                id: callId,
                tool: bareTool,
                ...(typeof rawInput.query === 'string' ? { query: rawInput.query.slice(0, 120) } : {}),
                ...(typeof rawInput.url === 'string' ? { url: rawInput.url.slice(0, 240) } : {}),
              }],
            })
          }
          if (update.status === 'completed' || update.status === 'failed') {
            const info = seenTools.get(callId) || { bareTool, round: researchRound }
            const ok = update.status === 'completed'
            const label = update._meta?.lumen?.label || (ok ? `已完成 ${info.bareTool}` : `${info.bareTool} 未成功`)
            onEvent({
              type: 'research',
              phase: 'done',
              round: info.round,
              results: [{ tool: info.bareTool, ok, label }],
            })
            const srcs = extractMcpSources(update)
            if (srcs?.length) {
              for (const s of srcs) {
                if (s?.url) mergedSources.set(s.url, s)
              }
              onEvent({ type: 'sources', sources: [...mergedSources.values()].slice(0, 24) })
            }
          }
          return
        }
        if (update.sessionUpdate === 'agent_thought_chunk' && update.content?.type === 'text') {
          onEvent({ type: 'reasoning', text: update.content.text })
        } else if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
          onEvent({ type: 'text', text: update.content.text })
        }
      }, { allowWebMcp })
      const abort = () => {
        try { if (sid) rpc.notify('session/cancel', { sessionId: sid }) } catch {}
        if (!sid) rpc.close()
        else grace = setTimeout(() => rpc.close(), 500)
      }
      signal?.addEventListener('abort', abort, { once: true })
      try {
        const result = await rpc.call('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'lumen-pwa', version: '2' } })
        if (result?.protocolVersion !== 1) throw new Fault('protocol_version', 'ACP 协议版本不受支持。')
        const created = await rpc.call('session/new', { cwd, mcpServers })
        sid = created?.sessionId
        if (typeof sid !== 'string' || !sid.length) throw err()
        signal?.throwIfAborted()
        const modelChoices = choices(created.configOptions, 'model')
        if (!modelChoices.length) throw new Fault('model_catalog', '官方 ACP 没有列出模型，未使用默认替代。')
        return await work({ sid, rpc, created, modelChoices, listen: fn => { onEvent = fn; readyForContent = true } })
      } finally { signal?.removeEventListener('abort', abort) }
    } finally { clearTimeout(grace); rpc?.close(); busy = false }
  }
  return {
    async models() {
      if (catalog && (Date.now() < expires || busy)) return catalog
      if (discovering) return discovering
      discovering = session(async ({ modelChoices, created }) => {
        const effortMap = inferEffortMap(created)
        const currentId = created.configOptions?.find(o => o.id === 'model')?.currentValue
        const activeThoughtLevels = choices(created.configOptions, 'thought_level').map(o => o.value)
        catalog = modelChoices.map(({ value: id, name }) => {
          const levels = currentId === id && activeThoughtLevels.length
            ? activeThoughtLevels
            : (effortMap.get(id) ?? [])
          return {
            id,
            name,
            runtime: 'antigravity',
            family: 'Antigravity ACP',
            ...(levels.length ? { capabilities: { reasoning: { supported: true, effort: levels } } } : {}),
          }
        })
        expires = Date.now() + 120000; return catalog
      }, AbortSignal.timeout(25000)).finally(() => { discovering = null })
      return discovering
    },
    async answer(input, write, signal) {
      const enableWeb = input.web_tools === true
      const mcpServers = enableWeb
        ? [{ name: 'lumen-web', command: process.execPath, args: [webMcpPath], env: mcpEnvList(input.prior_sources) }]
        : []
      return session(async ({ sid, rpc, created, modelChoices, listen }) => {
        const { model, reasoning_effort: effort } = input
        if (!modelChoices.some(x => x.value === model)) throw new Fault('model_unavailable', '所选模型不在官方会话的可用列表内。', 422)
        let options = created.configOptions
        const set = async (configId, value) => {
          const changed = await rpc.call('session/set_config_option', { sessionId: sid, configId, value })
          options = changed?.configOptions
          if (options?.find(x => x.id === configId)?.currentValue !== value) throw err()
        }
        if (options.find(x => x.id === 'model').currentValue !== model) await set('model', model)
        if (effort) {
          if (!choices(options, 'thought_level').some(x => x.value === effort)) throw new Fault('effort_unavailable', '当前模型不支持所选思考档位。', 422)
          await set('thought_level', effort)
        }
        signal.throwIfAborted()
        let visible = false
        listen(event => {
          if (event.type === 'text') {
            if (typeof event.text === 'string' && event.text) {
              write(event)
              visible ||= !!event.text.trim()
            }
          } else {
            write(event)
          }
        })
        // The NEW native session has no history. Never combine native replay with
        // browser history. A prefix also makes typed slash commands ordinary data.
        const text = 'Lumen 的私人对话。按当前答疑要求，回答 transcript 中最后一个 user 问题。\n' + JSON.stringify({
          answerInstructions: input.system || '',
          transcript: input.messages.map(({ role, content }) => ({ role, content })),
        })
        const result = await rpc.call('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text }] })
        signal.throwIfAborted()
        if (result.stopReason === 'max_tokens') {
          throw new Fault('output_limit', '已达到模型本次输出上限，已保留已生成内容。', 200)
        }
        if (result.stopReason !== 'end_turn' || !visible) throw new Fault('acp_incomplete', '上游没有完整结束回答，已保留输出。')
      }, signal, { mcpServers, allowWebMcp: enableWeb })
    },
  }
}
