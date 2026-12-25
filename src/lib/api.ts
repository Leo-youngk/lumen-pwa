import { begin, replay, RunError, validRunId } from './durableChat'
import { createParser } from 'eventsource-parser'

/** Shape returned by `/api/models`. */
export interface ModelOption {
  id: string
  name: string
  family: string
  capacity?: string
  contextTokens?: number
  inputTokens?: number
  outputTokens?: number
  reasoningOptions: ReasoningOption[]
  protocol?: ModelProtocol
}

/* Providers name their effort levels differently (heavy, thinking, dynamic…).
   Keep the known set typed for the labels, but allow any string through so a
   level we have not seen is still selectable instead of being filtered out. */
export type ReasoningOption = 'none' | 'on' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | (string & {})
export type ModelProtocol = 'chat-completions' | 'responses' | 'messages' | 'gemini'
export const modelProtocols = ['chat-completions', 'responses', 'messages', 'gemini'] as const

export const REASONING_LABELS: Record<string, string> = {
  none: '关闭',
  on: '开启',
  minimal: '最低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最高',
  ultra: '极限',
}

interface RawModel {
  id?: string
  name?: string
  family?: string
  context_length?: number
  context_window?: number
  max_context_tokens?: number
  top_provider?: { context_length?: number }
  limit?: { context?: number; input?: number; output?: number }
  max_output_tokens?: number
  capabilities?: { reasoning?: { supported?: boolean; effort?: unknown; toggle?: boolean } }
  api?: Partial<Record<ModelProtocol | 'generate-content', unknown>>
  recommended_api?: string
  /** `chat` | `embedding` | … — only chat models belong in the picker. */
  type?: string
}

export type SourceAccessStatus =
  | 'searched'
  | 'fetched_partial'
  | 'fetched_full'
  | 'abstract_only'
  | 'metadata_only'
  | 'paywalled'
  | 'blocked'
  | 'unavailable'

export interface ResearchSource {
  id: number
  url: string
  domain: string
  title: string
  kind?: string
  status: SourceAccessStatus
  snippet?: string
  publishedAt?: string
  authors?: string
  doi?: string
  fetchedChars?: number
  totalChars?: number
  extractor?: string
}

export interface ResearchStep {
  round: number
  phase: 'start' | 'done'
  tool: string
  label: string
  query?: string
  url?: string
  ok?: boolean
  count?: number
}

/** A single streamed event from `/api/chat` or durable `/api/runs/.../events`. */
export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | {
      type: 'research'
      phase: 'start' | 'done'
      round: number
      calls?: Array<{ id?: string; tool: string; query?: string; url?: string }>
      results?: Array<{ tool: string; ok: boolean; label: string; count?: number; url?: string }>
    }
  | { type: 'sources'; sources: ResearchSource[] }
  | { type: 'usage'; input?: number; output?: number; total?: number; cacheReadInput?: number; cacheWriteInput?: number; reasoningOutput?: number; source?: string }
  | { type: 'done' }
  | { type: 'error'; error: string; code?: string; status?: number; retryAfterMs?: number }

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly retryAfterMs?: number,
    readonly requestId?: string,
    readonly terminal = false,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/** Turn a context-token count into the compact label the picker shows. */
export function formatCapacity(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return ''
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`
  }
  return `${Math.round(tokens / 1000)}K`
}

function readContextTokens(raw: RawModel): number | undefined {
  const candidates = [
    raw.context_length,
    raw.context_window,
    raw.max_context_tokens,
    raw.top_provider?.context_length,
    raw.limit?.context,
  ]
  const value = candidates.find(
    (item): item is number => Number.isSafeInteger(item) && (item ?? 0) > 0,
  )
  return value
}

function reasoningOptions(model: RawModel, protocol?: ModelProtocol): ReasoningOption[] {
  const reasoning = model.capabilities?.reasoning
  if (!reasoning?.supported) return []
  const options = new Set<ReasoningOption>()
  if (reasoning.toggle) options.add('none')
  if (Array.isArray(reasoning.effort)) {
    // Keep whatever the provider names its levels. Filtering against our own
    // label table silently dropped levels we had not enumerated yet, which is
    // why some models appeared to stop at `high` with no `max`.
    for (const level of reasoning.effort) {
      if (typeof level === 'string' && level.trim()) options.add(level.trim())
    }
  }
  if (reasoning.toggle && options.size === 1 && protocol !== 'responses') options.add('on')
  return [...options]
}

export interface ClientOptions {
  /** Extra headers sent with every request. Carries the provider key override. */
  headers: () => Record<string, string>
}

export class LumenClient {
  private durable = false
  get supportsDurableRuns() { return this.durable }
  async cancelRun(id: string): Promise<void> {
    if (!validRunId(id)) throw new ApiError('无效的生成标识。', 400)
    const r = await this.request('/api/runs/'+id+'/cancel',{method:'POST',signal:AbortSignal.timeout(10000)})
    if(!r.ok) throw new ApiError('未确认上游已收到停止请求。',r.status)
  }
  async resumeRun(id:string,onEvent:(e:ChatEvent)=>void,signal?:AbortSignal):Promise<void> {
    try { await replay(this.request.bind(this),id,onEvent,signal) } catch(e) {
      if(e instanceof RunError)throw new ApiError(e.message,e.status,e.code,undefined,id,e.terminal)
      throw e
    }
  }
  constructor(
    private readonly origin = '',
    private readonly options: ClientOptions = { headers: () => ({}) },
  ) {}

  private url(path: string): string {
    return `${this.origin}${path}`
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await fetch(this.url(path), {
      ...init,
      credentials: 'same-origin',
      headers: {
        ...this.options.headers(),
        ...init.headers,
      },
    })
    if (response.status === 401) {
      throw new ApiError('登录已过期，请重新进入。', 401)
    }
    return response
  }

  async session(signal: AbortSignal): Promise<boolean> {
    const response = await fetch(this.url('/api/auth'), { credentials: 'same-origin', signal })
    if (response.status === 401) return false
    if (!response.ok) throw new ApiError('暂时无法确认登录状态。', response.status)
    const data = (await response.json()) as { authenticated?: boolean }
    if (typeof data?.authenticated !== 'boolean') throw new Error('登录服务返回了无效响应。')
    return data.authenticated
  }

  async signIn(token: string): Promise<void> {
    const response = await fetch(this.url('/api/auth'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    })
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as { error?: string }
      throw new ApiError(data.error ?? '访问令牌不正确。', response.status)
    }
  }

  async models(signal?: AbortSignal): Promise<ModelOption[]> {
    const response = await this.request('/api/models', { signal })
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as { error?: string; code?: string; retryAfterMs?: number }
      throw new ApiError(data.error ?? '模型列表获取失败。', response.status, data.code, data.retryAfterMs)
    }
    const data = (await response.json()) as { data?: RawModel[]; runtime?: string } | RawModel[]
    const list = Array.isArray(data) ? data : data?.data
    if (!Array.isArray(list)) throw new ApiError('模型列表格式异常，请检查模型服务。', 502)
    this.durable = !Array.isArray(data) && data.runtime === 'antigravity'
    const ids = new Set<string>()
    return list
      .filter((item): item is RawModel & { id: string } => {
        if (typeof item?.id !== 'string' || !item.id.trim() || ids.has(item.id)) return false
        if ((item.type ?? 'chat') !== 'chat') return false
        ids.add(item.id)
        return true
      })
      .map(item => {
        const contextTokens = readContextTokens(item)
        const outputTokens = [item.limit?.output, item.max_output_tokens]
          .find((limit): limit is number => Number.isSafeInteger(limit) && (limit ?? 0) > 0)
        const protocol = modelProtocols.find(value => value === item.recommended_api)
          ?? (item.recommended_api === 'generate-content' || item.api?.['generate-content'] ? 'gemini' : undefined)
          ?? modelProtocols.find(value => item.api?.[value])
        return {
          id: item.id,
          name: item.name || item.id,
          family: item.family || '服务端',
          capacity: contextTokens ? formatCapacity(contextTokens) : undefined,
          contextTokens,
          inputTokens: item.limit?.input,
          outputTokens,
          protocol,
          reasoningOptions: reasoningOptions(item, protocol),
        }
      })
  }

  async health(): Promise<{
    ok: boolean
    provider: string
    model: string | null
    quota?: number | null
    runtime?: string
    webTools?: boolean
    acpAvailable?: boolean
  }> {
    const response = await this.request('/api/health')
    if (!response.ok) throw new ApiError('服务状态不可用。', response.status)
    return response.json()
  }

  /**
   * Stream a reply. `onEvent` fires for every server-sent event; the promise
   * resolves once the stream is closed, and rejects if the server reported an
   * error or the connection dropped mid-answer.
   */
  async chat(
    body: Record<string, unknown>,
    onEvent: (event: ChatEvent) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    if(this.durable){
      try { return await begin(this.request.bind(this),body,onEvent,signal) } catch(e) {
        if(e instanceof RunError) throw new ApiError(e.message,e.status,e.code,undefined,String(body.lumen_run_id??''),e.terminal)
        throw e
      }
    }
    const connection = new AbortController()
    const connectedSignal = signal ? AbortSignal.any([signal, connection.signal]) : connection.signal
    let timer: ReturnType<typeof setTimeout> | undefined
    const watchConnection = () => {
      clearTimeout(timer)
      timer = setTimeout(() => connection.abort(), 55_000)
    }
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    let failure: ApiError | undefined
    let requestId: string | undefined
    try {
      watchConnection()
      const response = await this.request('/api/chat', {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { Accept: 'text/event-stream', 'Content-Type': 'application/json' },
        signal: connectedSignal,
      })
      watchConnection()

      requestId = response.headers.get('X-Lumen-Request-Id') ?? undefined
      if (!response.ok || !response.body) {
        const detail = await response.json().catch(() => null)
        const message = typeof detail?.error === 'string' ? detail.error
          : 'Lumen 服务暂时无法响应（HTTP ' + response.status + '）。'
        const code = typeof detail?.code === 'string' ? detail.code
          : response.status === 429 ? 'rate_limit'
            : response.status >= 500 ? 'upstream_unavailable' : undefined
        throw new ApiError(message, response.status, code, detail?.retryAfterMs, requestId)
      }
      if (/^(text\/html|application\/json)\b/i.test(response.headers.get('Content-Type') ?? '')) {
        throw new ApiError('Lumen 没有收到流式回复，请重新连接。', response.status, 'transport_interrupted')
      }

      reader = response.body.getReader()
      const decoder = new TextDecoder()
      let completed = false
      let eof = false
      const parser = createParser({
        maxBufferSize: 8 * 1024 * 1024,
        onError(error) {
          if (error.type === 'max-buffer-size-exceeded') throw new ApiError('单条回复数据过大，连接已中止。', 200)
        },
        onEvent({ data }) {
          if (completed || !data) return
          let event: ChatEvent
          try {
            event = JSON.parse(data) as ChatEvent
          } catch {
            throw eof
              ? new ApiError('回复连接中断，回答未完整返回。', 0, 'transport_interrupted', undefined, requestId)
              : new ApiError('回复数据格式异常，回答未完整接收。请重试。', 200)
          }
          if (!event || typeof event !== 'object' || Array.isArray(event)) throw new ApiError('回复数据格式异常。', 200)
          if ((event.type === 'text' || event.type === 'reasoning') && typeof event.text !== 'string') {
            throw new ApiError('回复数据格式异常。', 200)
          }
          if (event.type === 'done') completed = true
          if (event.type === 'error') {
            failure = new ApiError(event.error || '模型服务返回了错误。', event.status ?? 200, event.code, event.retryAfterMs, requestId)
          }
          onEvent(event)
        },
      })

      while (!completed && !failure) {
        const { done, value } = await reader.read()
        eof = done
        watchConnection()
        parser.feed(done ? decoder.decode() + '\n\n' : decoder.decode(value, { stream: true }))
        if (done) break
      }
      if (failure) throw failure
      if (!completed) throw new ApiError('回复连接中断，回答未完整返回。', 0, 'transport_interrupted', undefined, requestId)
    } catch (error) {
      signal?.throwIfAborted()
      if (failure) throw failure
      if (error instanceof ApiError) throw error
      if (connection.signal.aborted || error instanceof TypeError) {
        throw new ApiError('设备与 Lumen 的连接中断，请检查网络。', 0, 'transport_interrupted', undefined, requestId)
      }
      throw error
    } finally {
      clearTimeout(timer)
      void reader?.cancel().catch(() => {})
      reader?.releaseLock()
    }
  }

  async conversations<T>(signal?: AbortSignal): Promise<T> {
    const response = await this.request('/api/conversations', { signal })
    if (!response.ok) throw new ApiError('云端对话读取失败。', response.status)
    return response.json()
  }

  async saveConversations(payload: unknown): Promise<void> {
    const response = await this.request('/api/conversations', {
      method: 'PUT',
      body: JSON.stringify(payload),
      headers: { 'Content-Type': 'application/json' },
    })
    if (!response.ok) throw new ApiError('云端同步失败。', response.status)
  }

}
