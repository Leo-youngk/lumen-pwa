// Only the operator can set the origin. Never forward cookies, client provider keys,
// email, raw upstream request URLs or redirect responses to the private sidecar.
import { mergeSystemPrompt } from './iui-prompt.mjs'
import { applyPersonalContext, acpMemoryBase, memoryCueInstruction } from './personal-context.mjs'
import { withAnswerPolicy } from './answer-policy.mjs'
import { SourceLedger } from './research/tools.mjs'
const json = (value, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } })
export async function agyGateway(req, env) {
  const path = new URL(req.url).pathname, method = req.method
  const acpAvailable = Boolean(env.LUMEN_ACP_ORIGIN && typeof env.LUMEN_ACP_TOKEN === 'string' && env.LUMEN_ACP_TOKEN.length >= 32)
  if (path === '/api/health' && method === 'GET') return json({ ok: true, provider: 'antigravity', model: null, quota: null, runtime: 'antigravity', webTools: true, acpAvailable, configured: acpAvailable })
  if (path === '/api/chat' && method === 'POST') return json({ code: 'durable_client_required', error: 'Antigravity 模式仅支持新版 Lumen 的可恢复会话，请刷新应用。' }, 409)
  let route
  if (path === '/api/models' && method === 'GET') route = '/models'
  else if (path === '/api/runs' && method === 'POST') route = '/runs'
  else if (/^\/api\/runs\/[a-f0-9-]{36}\/events$/i.test(path) && method === 'GET') {
    const after = new URL(req.url).searchParams.get('after') ?? '0'
    if (!/^\d{1,8}$/.test(after)) return json({ error: '无效游标。' }, 400)
    route = path.slice(4) + '?after=' + after
  }
  else if (/^\/api\/runs\/[a-f0-9-]{36}\/cancel$/i.test(path) && method === 'POST') route = path.slice(4)
  else return null
  if (req.headers.has('X-Api-Key') || req.headers.has('X-Api-Base')) return json({ code: 'provider_mismatch', error: '私人 Antigravity 入口不能与其他 API 服务设置混用。请切回服务端连接。' }, 409)
  if (!env.LUMEN_ACP_ORIGIN || typeof env.LUMEN_ACP_TOKEN !== 'string' || env.LUMEN_ACP_TOKEN.length < 32) return json({ code: 'acp_not_configured', error: '私人 ACP 服务尚未配置，未请求其他模型。' }, 503)
  let base
  try { base = new URL(env.LUMEN_ACP_ORIGIN); if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash) throw Error() } catch { return json({ code: 'acp_not_configured', error: '私人 ACP 入口配置错误。' }, 503) }
  let body
  if (route === '/runs') {
    const length = Number(req.headers.get('Content-Length') || 0)
    if (length > 1048576) return json({ code: 'context_limit', error: '输入过长，请先压缩上下文。' }, 413)
    let b
    try {
      const reader = req.body?.getReader(); if (!reader) throw Error()
      const decoder = new TextDecoder(); let total = 0, raw = ''
      try { for (;;) { const { done, value } = await reader.read(); if (done) break; total += value.length; if (total > 1048576) { await reader.cancel(); return json({ code: 'context_limit', error: '输入过长，请先压缩上下文。' }, 413) } raw += decoder.decode(value, { stream: true }) } raw += decoder.decode() } finally { reader.releaseLock() }
      b = JSON.parse(raw)
    } catch { return json({ error: '无效 JSON 请求。' }, 400) }
    if (!b || !Array.isArray(b.messages) || b.messages.length > 80 || b.messages.at(-1)?.role !== 'user' ||
      !b.messages.every(x => x && ['user', 'assistant'].includes(x.role) && typeof x.content === 'string') ||
      (typeof b.system === 'string' && b.system.length > 48000)) return json({ code: 'invalid_request', error: '消息不完整或过长。' }, 400)
    const mode = ['auto', 'visual-first'].includes(b.generative_ui_mode) ? b.generative_ui_mode : 'text-only'
    const webTools = b.web_tools === true
    const priorLedger = webTools && Array.isArray(b.prior_sources) ? new SourceLedger(b.prior_sources) : null
    const merged = mergeSystemPrompt(typeof b.system === 'string' ? b.system : '', mode)
    const system = [
      b.reply_profile === 'knowledge-v1'
        ? withAnswerPolicy(merged, { webTools, priorSourcesNote: priorLedger?.priorContextNote() || '' })
        : merged,
      memoryCueInstruction(b.memory_cue),
    ].filter(Boolean).join('\n\n')
    const messages = b.messages.map(({ role, content }) => ({ role, content }))
    if (b.personal_context != null && (!acpMemoryBase(env) || !await applyPersonalContext(messages, b.personal_context, b.model, acpMemoryBase(env)))) {
      return json({ error: '记忆授权与当前模型或私人服务不一致。内容未发送。', code: 'memory_target_mismatch' }, 409)
    }
    body = JSON.stringify({
      id: b.lumen_run_id,
      session_id: b.session_id,
      model: b.model,
      messages,
      system,
      reasoning_effort: b.reasoning_effort,
      web_tools: webTools,
      ...(webTools && Array.isArray(b.prior_sources) ? { prior_sources: b.prior_sources.slice(0, 24) } : {}),
    })
  }
  const stream = method === 'GET' && route.includes('/events?') && req.headers.get('Accept') === 'text/event-stream'
  const h = { 'Authorization': 'Bearer ' + env.LUMEN_ACP_TOKEN, 'Accept': stream ? 'text/event-stream' : 'application/json' }
  if (body) h['Content-Type'] = 'application/json'
  if (env.LUMEN_ACCESS_CLIENT_ID && env.LUMEN_ACCESS_CLIENT_SECRET) {
    h['CF-Access-Client-Id'] = env.LUMEN_ACCESS_CLIENT_ID; h['CF-Access-Client-Secret'] = env.LUMEN_ACCESS_CLIENT_SECRET
  }
  try {
    // Submission becomes independent once durably accepted. A lost reply is
    // resolved by looking up the run ID; never resubmit an ambiguous request.
    const r = await fetch(base.origin + route, { method, headers: h, body, redirect: 'manual', signal: stream ? req.signal : AbortSignal.timeout(40_000) })
    if (stream && r.ok && r.headers.get('content-type')?.startsWith('text/event-stream')) {
      return new Response(r.body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'private, no-store, no-transform', 'X-Accel-Buffering': 'no' } })
    }
    if (!r.headers.get('content-type')?.includes('application/json') || [401, 403].includes(r.status)) {
      void r.body?.cancel().catch(() => {}); return json({ code: 'acp_connection', error: '私人服务连接或服务身份认证未通过。' }, 502)
    }
    return new Response(r.body, { status: r.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' } })
  } catch { return json({ code: 'acp_connection', error: '无法确认私人服务状态。不会重新发送问题或切换模型。' }, 503) }
}
