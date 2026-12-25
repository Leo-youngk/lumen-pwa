// Private, single-owner sidecar. Node >=24 (or Node 22 with node:sqlite). No credential is stored in the journal.
import { DatabaseSync } from 'node:sqlite'
import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { EventEmitter } from 'node:events'
import { agentRuntime, preflight, Fault } from './agent.mjs'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const invalid = () => new Fault('invalid_request', '无效的 Lumen 请求。', 400)
const response = (res, status, data) => { if (!res.destroyed) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(data)) } }
async function readBody(req) {
  let bytes = 0, parts = []
  for await (const part of req) { bytes += part.length; if (bytes > 1_048_576) throw new Fault('context_limit', '对话超过传输预算，请压缩上下文。', 413); parts.push(part) }
  try { return JSON.parse(Buffer.concat(parts).toString()) } catch { throw invalid() }
}
function inputOf(body) {
  if (!body || !uuid.test(body.id) || typeof body.session_id !== 'string' || !/^[\w-]{1,100}$/.test(body.session_id)
    || typeof body.model !== 'string' || !body.model.trim() || body.model.length > 256 || typeof body.system !== 'string' || body.system.length > 65536
    || body.reasoning_effort != null && (typeof body.reasoning_effort !== 'string' || body.reasoning_effort.length > 50)
    || !Array.isArray(body.messages) || !body.messages.length || body.messages.length > 80 || body.messages.at(-1)?.role !== 'user'
    || !body.messages.every(x => x && ['user', 'assistant'].includes(x.role) && typeof x.content === 'string' && x.content.length <= 400000)
    || body.messages.reduce((n, m) => n + m.content.length, 0) > 600000) throw invalid()
  return {
    id: body.id,
    session_id: body.session_id,
    model: body.model,
    system: body.system,
    reasoning_effort: body.reasoning_effort ?? null,
    web_tools: body.web_tools === true,
    ...(Array.isArray(body.prior_sources) ? { prior_sources: body.prior_sources.slice(0, 24) } : {}),
    messages: body.messages.map(({ role, content }) => ({ role, content })),
  }
}
const hash = s => createHash('sha256').update(s).digest()
export function libraryServer({ path, token, runtime = agentRuntime(), runLimitMs = 600000, pageWaitMs = 12000 }) {
  if (typeof token !== 'string' || token.length < 32) throw Error('A dedicated 32+ character LUMEN_ACP_TOKEN is required')
  const owner = new DatabaseSync(path === ':memory:' ? path : path + '.owner')
  try { owner.exec('PRAGMA busy_timeout=0;BEGIN EXCLUSIVE') } catch (e) { owner.close(); throw Error('Another journal owner is active', { cause: e }) }
  const db = new DatabaseSync(path); db.exec(`PRAGMA journal_mode=WAL;PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, session TEXT NOT NULL, digest TEXT NOT NULL, status TEXT NOT NULL, ts INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS events(run TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, seq INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(run,seq));`)
  const add = db.prepare('INSERT INTO events VALUES(?,?,?)')
  const state = db.prepare('SELECT status,digest FROM runs WHERE id=?')
  const rows = db.prepare('SELECT seq,data FROM events WHERE run=? AND seq>? ORDER BY seq LIMIT 64')
  const last = db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM events WHERE run=?')
  const setStatus = db.prepare('UPDATE runs SET status=? WHERE id=?')
  const bus = new EventEmitter(), active = new Map()
  // Only one OS service may own this journal; see systemd unit. Never re-prompt on startup.
  const finish = (id, status, error) => {
    let seq = last.get(id).seq
    db.exec('BEGIN IMMEDIATE')
    try {
      if (error) add.run(id, ++seq, JSON.stringify({ type: 'error', error: error.message, code: error.code, status: error.status }))
      add.run(id, ++seq, '{"type":"done"}'); setStatus.run(status, id); db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    bus.emit(id)
  }
  for (const { id } of db.prepare("SELECT id FROM runs WHERE status='running'").all()) {
    finish(id, 'interrupted', new Fault('run_interrupted', '服务曾重启，已保留生成内容，未重新请求模型。'))
  }
  function prune() {
    const cutoff = Date.now() - 86400000
    db.prepare("DELETE FROM events WHERE run IN(SELECT id FROM runs WHERE ts<? AND status!='running' AND status!='expired')").run(cutoff)
    db.prepare("UPDATE runs SET status='expired' WHERE ts<? AND status NOT IN('running','expired')").run(cutoff)
    // Keep only opaque (UUID, hash) dedup tombstones for 30 days.
    db.prepare("DELETE FROM runs WHERE status='expired' AND ts<?").run(Date.now() - 30 * 86400000)
  }
  prune(); const gc = setInterval(prune, 3600000); gc.unref()
  async function work(input, control) {
    let seq = 0, chars = 0, buffer = '', reasoningBuffer = '', timer
    function flush() {
      clearTimeout(timer); timer = undefined
      let emitted = false
      if (reasoningBuffer) { add.run(input.id, ++seq, JSON.stringify({ type: 'reasoning', text: reasoningBuffer })); reasoningBuffer = ''; emitted = true }
      if (buffer) { add.run(input.id, ++seq, JSON.stringify({ type: 'text', text: buffer })); buffer = ''; emitted = true }
      if (emitted) bus.emit(input.id)
    }
    const timeout = setTimeout(() => control.abort(new Fault('upstream_timeout', '等待时间已到，已请求取消上游。', 504)), runLimitMs)
    try {
      await runtime.answer(input, event => {
        if (control.signal.aborted || !event || typeof event !== 'object') return
        if (event.type === 'text' && typeof event.text === 'string') {
          chars += event.text.length
          if (chars > 1000000 || seq >= 12000) throw new Fault('output_limit', '本次输出超过记录预算，已保留已生成的内容。', 413)
          buffer += event.text
          if (seq === 0 || buffer.length >= 4096) flush()
          else if (!timer) timer = setTimeout(flush, 60)
          return
        }
        if (event.type === 'reasoning' && typeof event.text === 'string') {
          chars += event.text.length
          if (chars > 1000000 || seq >= 12000) throw new Fault('output_limit', '本次输出超过记录预算，已保留已生成的内容。', 413)
          reasoningBuffer += event.text
          if (reasoningBuffer.length >= 4096) flush()
          else if (!timer) timer = setTimeout(flush, 60)
          return
        }
        if (event.type === 'research' || event.type === 'sources' || event.type === 'usage') {
          flush()
          if (seq < 12000) {
            add.run(input.id, ++seq, JSON.stringify(event))
            bus.emit(input.id)
          }
        }
      }, control.signal)
      control.signal.throwIfAborted(); flush(); finish(input.id, 'complete')
    } catch (e) {
      flush()
      const why = control.signal.reason instanceof Fault ? control.signal.reason : e instanceof Fault ? e : new Fault('acp_unavailable', '生成中断，未自动重试。')
      finish(input.id, why.code === 'run_canceled' ? 'canceled' : 'interrupted', why)
    } finally { clearTimeout(timeout); clearTimeout(timer); active.delete(input.id) }
  }
  const server = createServer(async (req, res) => {
    try {
      if (!timingSafeEqual(hash(req.headers.authorization ?? ''), hash('Bearer ' + token))) return response(res, 401, { code: 'unauthorized' })
      const url = new URL(req.url, 'http://localhost')
      if (req.method === 'GET' && url.pathname === '/models') return response(res, 200, { runtime: 'antigravity', data: await runtime.models() })
      if (req.method === 'POST' && url.pathname === '/runs') {
        const input = inputOf(await readBody(req)), digest = hash(JSON.stringify(input)).toString('hex'), seen = state.get(input.id)
        if (seen) {
          if (!seen.digest && seen.status === 'canceled') throw new Fault('run_canceled', '已取消，未启动生成。', 409)
          if (seen.digest !== digest) throw new Fault('id_conflict', '请求标识已用于其他内容。', 409)
          if (seen.status === 'expired') throw new Fault('run_expired', '该回答的恢复窗口已过。', 410)
          return response(res, 200, { id: input.id, status: seen.status })
        }
        if (active.size) throw new Fault('acp_busy', '已有回答在生成，未启动其他请求。', 409)
        db.prepare('INSERT INTO runs VALUES(?,?,?,?,?)').run(input.id, input.session_id, digest, 'running', Date.now())
        const ctl = new AbortController(); active.set(input.id, ctl)
        response(res, 202, { id: input.id, status: 'running' }); void work(input, ctl); return
      }
      const match = /^\/runs\/([^/]+)\/(events|cancel)$/.exec(url.pathname)
      if (!match || !uuid.test(match[1])) return response(res, 404, { code: 'not_found' })
      const [, id, op] = match
      const run = state.get(id)
      if (!run && req.method === 'POST' && op === 'cancel') {
        // A stop can overtake submit on a mobile network. Keep a tombstone so
        // that the late POST cannot start an unwanted model turn.
        db.prepare('INSERT INTO runs VALUES(?,?,?,?,?)').run(id, '', '', 'running', Date.now())
        finish(id, 'canceled', new Fault('run_canceled', '已取消，未启动生成。', 409))
        return response(res, 200, { id, status: 'canceled' })
      }
      if (!run) return response(res, 404, { code: 'run_not_found', error: '未找到这个生成任务。' })
      if (run.status === 'expired') return response(res, 410, { code: 'run_expired', error: '此任务的 24 小时恢复窗口已过。' })
      if (req.method === 'POST' && op === 'cancel') {
        active.get(id)?.abort(new Fault('run_canceled', '已请求停止生成。', 409))
        return response(res, 200, { id, status: active.has(id) ? 'cancel_requested' : run.status })
      }
      if (req.method !== 'GET' || op !== 'events') return response(res, 405, { code: 'method_not_allowed' })
      const raw = url.searchParams.get('after') ?? '0'
      if (!/^\d{1,8}$/.test(raw) || +raw > last.get(id).seq) throw invalid()
      if (req.headers.accept === 'text/event-stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'private, no-store, no-transform', 'X-Accel-Buffering': 'no' })
        res.write(': connected\n\n')
        let cursor = +raw
        const wake = () => new Promise(resolve => {
          const done = () => { clearTimeout(t); bus.off(id, done); res.off('close', done); resolve() }
          const t = setTimeout(done, 10000); bus.once(id, done); res.once('close', done)
        })
        const send = frame => res.write(frame) ? Promise.resolve() : new Promise(resolve => {
          const end = () => { res.off('drain', end); res.off('close', end); resolve() }; res.once('drain', end); res.once('close', end)
        })
        while (!res.destroyed) {
          const batch = rows.all(id, cursor)
          for (const row of batch) {
            if (res.destroyed) return
            await send('id: ' + row.seq + '\ndata: ' + row.data + '\n\n'); cursor = row.seq
          }
          if (batch.length) continue
          if (state.get(id)?.status !== 'running') break
          // No asynchronous gap between the last SELECT and listener registration.
          await wake()
          if (!res.destroyed && !rows.get(id, cursor)) await send(': keepalive\n\n')
        }
        if (!res.destroyed) res.end()
        return
      }
      const poll = () => rows.all(id, +raw)
      let result = poll()
      if (!result.length && run.status === 'running') {
        await new Promise(resolve => { const done = () => { clearTimeout(t); bus.off(id, done); res.off('close', done); resolve() }; const t = setTimeout(done, pageWaitMs); bus.once(id, done); res.once('close', done) })
        if (res.destroyed) return; result = poll()
      }
      return response(res, 200, { id, status: state.get(id)?.status, events: result.map(row => ({ seq: row.seq, event: JSON.parse(row.data) })) })
    } catch (e) { const f = e instanceof Fault ? e : new Fault('acp_unavailable', 'Lumen 暂时无法连接 Antigravity。'); response(res, f.status, { error: f.message, code: f.code }) }
  })
  server.keepAliveTimeout = 5000; server.requestTimeout = 30000
  return {
    server, async close() {
      clearInterval(gc); for (const ctl of active.values()) ctl.abort(new Fault('run_interrupted', '服务正在关闭，未重试。'))
      await new Promise(r => server.close(r)); while (active.size) await new Promise(r => setTimeout(r, 20)); db.close(); owner.close()
    },
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077); preflight(process.env.HOME)
  if (!process.env.LUMEN_JOURNAL) throw Error('LUMEN_JOURNAL path required')
  const svc = libraryServer({ path: process.env.LUMEN_JOURNAL, token: process.env.LUMEN_ACP_TOKEN })
  svc.server.listen(Number(process.env.PORT ?? 3214), '127.0.0.1')
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void svc.close())
}
