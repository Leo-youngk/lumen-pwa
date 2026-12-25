import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { ApiError, LumenClient, type ChatEvent, type ModelOption, type ResearchSource, type ResearchStep } from '@/lib/api'
import { clearChatDraft } from '@/hooks/useChatDraft'
import { parseMemoryCue, publishCue } from '@/lib/memoryCue'
import { contextForTurn, suggestionsEnabled } from '@/lib/personalMemory'
import { resolveOutputLimit } from '@/lib/modelLimits'
import { lastPending, mayUseRuntime, terminalFailure } from '@/lib/pendingRun'
import { estimateTokens, plannedOverhead } from '@/lib/contextPlan'
import { branchSurfaces, forgetSurfaces } from '@/lib/interactiveHistory'
import { attachContinuity } from '@/lib/requestContext'
import { continuationQuestion, continuationWriter } from '@/lib/continuation'
import { bookContext, type ReadingProgress } from '../../client/features.js'
import { retryModel } from '../../client/retry-model.js'
import {
  loadProviders,
  migrateLegacyProvider,
  manualModelOption,
  providerHeadersFor,
  saveActiveProviderId,
  saveProviders,
  type ProviderProfile,
} from '@/lib/providers'
import {
  appendMetrics,
  loadMetrics,
  type NormalizedUsage,
  type RequestMetrics,
  type RequestStatus,
} from '@/lib/metrics'
import type { NoteCache } from '@/lib/readingCache'
import { digestOf, usableSnapshot } from '@/lib/compact'
import {
  endStream,
  pushStreamReasoning,
  pushStreamResearchSteps,
  pushStreamText,
  readStream,
  setStreamSources,
  startStream,
} from '@/state/streamStore'
import {
  DEFAULT_SETTINGS,
  KEYS,
  getBook,
  isPinned,
  loadConversations,
  loadModelChoices,
  loadSettings,
  loadSyncCode,
  loadUsage,
  newId,
  recordUsage,
  restoreConversations,
  saveConversations,
  saveModelChoices,
  saveSettings,
  type Conversation,
  type Message,
  type Settings,
  type UsageState,
  type UsageReport,
} from '@/lib/store'

type Status = 'checking' | 'authenticated' | 'unauthenticated' | 'unavailable'

export type ModelStatus =
  | { state: 'loading' }
  | { state: 'ready' }
  | { state: 'error'; message: string }

const pendingCatalog: ModelStatus = { state: 'loading' }
const emptyCatalog: ModelOption[] = []

interface ModelConnection {
  client: LumenClient
  manualModel?: ModelOption
}

interface ModelCatalog {
  connection: ModelConnection
  models: ModelOption[]
  status: ModelStatus
}

function modelConnection(
  profile: (Pick<ProviderProfile, 'baseUrl' | 'apiKey' | 'protocol' | 'modelId'> & { kind?: ProviderProfile['kind'] }) | null,
  legacyHeaders: Record<string, string> = {},
): ModelConnection {
  const headers = profile ? providerHeadersFor(profile) : legacyHeaders
  return {
    client: new LumenClient('', { headers: () => headers }),
    manualModel: profile?.kind !== 'antigravity-acp' && profile?.modelId
      ? manualModelOption(profile.modelId, profile.protocol ?? 'auto')
      : undefined,
  }
}

function discoverModels(connection: ModelConnection, signal: AbortSignal): Promise<ModelOption[]> {
  return connection.manualModel ? Promise.resolve([connection.manualModel]) : connection.client.models(signal)
}

interface LumenContextValue {
  status: Status
  retrySession: () => void
  settings: Settings
  updateSettings: (patch: Partial<Settings>) => void
  connectProvider: (apiBaseUrl: string, apiKey: string) => Promise<void>
  resetSettings: () => void

  providers: ProviderProfile[]
  activeProvider: ProviderProfile | null
  acpAvailable: boolean
  selectProvider: (id: string) => void
  saveProvider: (profile: ProviderProfile) => void
  removeProvider: (id: string) => void
  listProviderModels: (profile: ProviderProfile) => Promise<ModelOption[]>
  testProvider: (profile: ProviderProfile, model: ModelOption) => Promise<void>

  metrics: RequestMetrics[]
  clearRequestMetrics: () => void
  models: ModelOption[]
  modelStatus: ModelStatus
  refreshModels: () => void
  model: string
  setModel: (id: string) => void
  modelLabel: (id: string) => string

  conversations: Conversation[]
  activeId: string | null
  active: Conversation | null
  openConversation: (id: string | null) => void
  startConversation: (seed: Partial<Conversation>, open: boolean) => void
  updateConversation: (id: string, patch: Partial<Conversation>) => void
  branchConversation: (sourceId: string, messageId: string) => string | null
  deleteConversation: (id: string) => boolean
  togglePin: (id: string) => void
  clearAll: () => boolean
  storageError: string | null

  streaming: boolean
  streamingId: string | null
  readingProgress: ReadingProgress | null
  error: string | null
  clearError: () => void
  send: (text: string, quote?: string) => Promise<void>
  stop: () => void
  retry: () => Promise<void>
  continueAnswer: () => Promise<void>
  applyCompact: (snapshotId: string | null) => void
  generateCompact: (keepRecent: number) => Promise<
    { ok: true; id: string; summary: string; before: number; after: number } | { ok: false; error: string }
  >
  confirmCompact: (id: string) => Promise<boolean>

  usage: UsageState

  signIn: (token: string) => Promise<string | null>
  syncCode: string
  setSyncCode: (code: string) => void
}

const LumenContext = createContext<LumenContextValue | null>(null)

function providerHeaders(settings: Pick<Settings, 'apiBaseUrl' | 'apiKey'>): Record<string, string> {
  const headers: Record<string, string> = {}
  if (settings.apiKey?.trim()) headers['X-Api-Key'] = settings.apiKey.trim()
  if (settings.apiBaseUrl?.trim()) headers['X-Api-Base'] = settings.apiBaseUrl.trim()
  return headers
}

export function useLumen(): LumenContextValue {
  const value = useContext(LumenContext)
  if (!value) throw new Error('useLumen must be used inside <LumenProvider>')
  return value
}

/**
 * Build a conversation record. Kept outside the provider because `send` needs
 * the finished object back synchronously: `startConversation` only schedules a
 * state update, and the refs that mirror state are not refreshed until the
 * next render, so reading them back immediately would find nothing.
 */
function makeConversation(seed: Partial<Conversation> = {}): Conversation {
  const now = Date.now()
  return {
    id: seed.id ?? newId(),
    title: seed.title ?? '新对话',
    model: seed.model ?? '',
    modelProviderId: seed.modelProviderId,
    inferenceRuntime: seed.inferenceRuntime,
    messages: seed.messages ?? [],
    book: seed.book,
    branchOrigin: seed.branchOrigin,
    createdAt: seed.createdAt ?? now,
    updatedAt: seed.updatedAt ?? now,
  }
}

function deriveTitle(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return '新对话'
  return clean.length > 28 ? `${clean.slice(0, 28)}…` : clean
}

function modelContent(message: Message): string {
  if (!message.quote) return message.content
  return `我选中的上一条回答片段：\n${message.quote}\n\n我的追问：\n${message.content}`
}

function collectPriorSources(messages: Message[]): ResearchSource[] {
  const byUrl = new Map<string, ResearchSource>()
  for (const message of messages) {
    if (message.role !== 'assistant' || !message.sources?.length) continue
    for (const source of message.sources) {
      if (!source?.url) continue
      const existing = byUrl.get(source.url)
      if (!existing || existing.status === 'searched' || source.status === 'fetched_full') {
        byUrl.set(source.url, source)
      }
    }
  }
  return [...byUrl.values()].slice(-16)
}

function describeToolStart(call: { tool: string; query?: string; url?: string }): string {
  if (call.tool === 'web_search') return call.query ? `正在搜索「${call.query}」` : '正在联网搜索…'
  if (call.tool === 'academic_search') return call.query ? `正在检索学术文献「${call.query}」` : '正在检索学术文献…'
  if (call.tool === 'web_fetch') {
    if (call.url) {
      try {
        const host = new URL(call.url).hostname.replace(/^www\./, '')
        return `正在阅读 ${host}`
      } catch {
        return '正在读取网页正文…'
      }
    }
    return '正在读取网页正文…'
  }
  return `正在调用 ${call.tool}…`
}

function researchEventToSteps(event: Extract<ChatEvent, { type: 'research' }>): ResearchStep[] {
  if (event.phase === 'start' && Array.isArray(event.calls)) {
    return event.calls.map(call => ({
      round: event.round,
      phase: 'start' as const,
      tool: call.tool,
      label: describeToolStart(call),
      query: call.query,
      url: call.url,
    }))
  }
  if (event.phase === 'done' && Array.isArray(event.results)) {
    return event.results.map(result => ({
      round: event.round,
      phase: 'done' as const,
      tool: result.tool,
      label: result.label || (result.ok ? `已完成 ${result.tool}` : `${result.tool} 未成功`),
      url: result.url,
      ok: result.ok,
      count: result.count,
    }))
  }
  return []
}

/**
 * Coalesce streaming updates to animation frames (~20 Hz) so text commits align
 * with display vsync and ResizeObserver scroll pinning, avoiding mid-frame jitter.
 */
function createRafBatcher(onFlush: () => void, intervalMs = 48) {
  let rafId: number | undefined
  let timerId: number | undefined
  let lastAt = 0
  function cancel() {
    if (rafId !== undefined) {
      window.cancelAnimationFrame(rafId)
      rafId = undefined
    }
    if (timerId !== undefined) {
      window.clearTimeout(timerId)
      timerId = undefined
    }
  }
  function flush() {
    cancel()
    lastAt = performance.now()
    onFlush()
  }
  function schedule() {
    if (rafId !== undefined || timerId !== undefined) return
    const elapsed = lastAt === 0 ? intervalMs : performance.now() - lastAt
    if (elapsed >= intervalMs) {
      if (document.hidden) timerId = window.setTimeout(flush, 0)
      else rafId = window.requestAnimationFrame(() => { rafId = undefined; flush() })
    } else {
      const delay = Math.max(8, intervalMs - elapsed)
      timerId = window.setTimeout(() => {
        timerId = undefined
        if (document.hidden) flush()
        else rafId = window.requestAnimationFrame(() => { rafId = undefined; flush() })
      }, delay)
    }
  }
  return { schedule, flush, cancel }
}

export function LumenProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('checking')
  const [sessionAttempt, setSessionAttempt] = useState(0)
  const [settings, setSettings] = useState<Settings>(loadSettings)
  const [conversations, setConversations] = useState<Conversation[]>(loadConversations)
  const [historyReady, setHistoryReady] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null)
  const [modelRefresh, setModelRefresh] = useState(0)
  const [modelChoices, setModelChoices] = useState(loadModelChoices)
  const [streaming, setStreaming] = useState(false)
  const [streamingId, setStreamingId] = useState<string | null>(null)
  const [readingProgress, setReadingProgress] = useState<ReadingProgress | null>(null)
  const [error, setError] = useState<{ id: string; message: string } | null>(null)
  const [usage, setUsage] = useState<UsageState>(loadUsage)
  const [syncCode, setSyncCodeState] = useState<string>(loadSyncCode)
  const [storageError, setStorageError] = useState<string | null>(null)
  const [providers, setProviders] = useState<ProviderProfile[]>(() =>
    migrateLegacyProvider(loadProviders(), loadSettings()).profiles)
  const [activeProviderId, setActiveProviderId] = useState<string | null>(() =>
    migrateLegacyProvider(loadProviders(), loadSettings()).activeId)
  const [acpAvailable, setAcpAvailable] = useState(false)
  const [metrics, setMetrics] = useState<RequestMetrics[]>(loadMetrics)


  // Refs mirror state so the streaming callbacks and the client header hook
  // read the newest values without being re-created (which would restart the
  // model fetch on every keystroke in Settings).
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const conversationsRef = useRef(conversations)
  conversationsRef.current = conversations
  const activeIdRef = useRef(activeId)
  activeIdRef.current = activeId
  const activeProviderIdRef = useRef(activeProviderId)
  activeProviderIdRef.current = activeProviderId
  const abortRef = useRef<AbortController | null>(null)
  const durableObserver = useRef<{ id: string; conversationId: string; client: LumenClient } | null>(null)
  const attemptedResume = useRef(new Set<string>())
  const [resumeTick, setResumeTick] = useState(0)
  const streamCheckpoint = useRef<{
    id: string
    read: () => { text: string; reasoning: string; sources: ResearchSource[]; researchSteps: ResearchStep[] }
    previous?: Message
  } | null>(null)
  const bookNotes = useRef<{ key: string; notes: NoteCache; forceBatches: boolean; stats: { hits: number; misses: number } } | null>(null)

  const activeProvider = useMemo(
    () => providers.find(item => item.id === activeProviderId) ?? providers[0] ?? null,
    [providers, activeProviderId],
  )
  const activeProviderRef = useRef<ProviderProfile | null>(activeProvider)
  activeProviderRef.current = activeProvider

  const providerId = activeProvider?.id
  const providerKind = activeProvider?.kind
  const providerBase = activeProvider?.baseUrl
  const providerKey = activeProvider?.apiKey
  const providerProtocol = activeProvider?.protocol
  const providerModel = activeProvider?.modelId
  const legacyBase = activeProvider ? '' : settings.apiBaseUrl
  const legacyKey = activeProvider ? '' : settings.apiKey
  const connection = useMemo(
    () => modelConnection(
      providerId ? {
        kind: providerKind,
        baseUrl: providerBase ?? '',
        apiKey: providerKey ?? '',
        protocol: providerProtocol,
        modelId: providerModel,
      } : null,
      providerHeaders({ apiBaseUrl: legacyBase, apiKey: legacyKey }),
    ),
    [providerId, providerKind, providerBase, providerKey, providerProtocol, providerModel, legacyBase, legacyKey],
  )
  const models = catalog?.connection === connection ? catalog.models : emptyCatalog
  const modelStatus = catalog?.connection === connection ? catalog.status : pendingCatalog
  const providerScope = providerId ?? 'legacy'
  const chosenModelId = connection.manualModel?.id ?? modelChoices[providerScope]
  const selectedModelFor = useCallback((conversation?: Conversation | null) => {
    if (conversation?.modelProviderId && conversation.modelProviderId !== providerScope) return undefined
    const id = conversation?.model || chosenModelId
    return models.find(option => option.id === id)
  }, [models, providerScope, chosenModelId])
  const active = useMemo(
    () => conversations.find(item => item.id === activeId) ?? null,
    [conversations, activeId],
  )
  const model = selectedModelFor(active)?.id ?? ''
  const client = useMemo(() => new LumenClient(), [])

  /* ------------------------------------------------------------ bootstrap */

  useEffect(() => {
    let cancelled = false
    restoreConversations()
      .then(history => { if (!cancelled) setConversations(history) })
      .catch(() => {})
      .finally(() => { if (!cancelled) setHistoryReady(true) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 12_000)
    client
      .session(controller.signal)
      .then(authenticated => {
        if (!cancelled) setStatus(authenticated ? 'authenticated' : 'unauthenticated')
      })
      .catch(() => {
        if (!cancelled) setStatus('unavailable')
      })
      .finally(() => window.clearTimeout(timeout))
    return () => {
      cancelled = true
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [client, sessionAttempt])

  useEffect(() => {
    if (status !== 'authenticated') {
      setAcpAvailable(false)
      return
    }
    let cancelled = false
    client.health()
      .then(info => { if (!cancelled) setAcpAvailable(Boolean(info?.acpAvailable)) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [client, status])

  useEffect(() => {
    if (status !== 'authenticated') return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)])
    setCatalog({ connection, models: emptyCatalog, status: pendingCatalog })
    discoverModels(connection, signal)
      .then(list => {
        if (controller.signal.aborted) return
        if (!list.length) throw new Error('服务没有返回可用的对话模型。')
        setCatalog({ connection, models: list, status: { state: 'ready' } })
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return
        if (failure instanceof ApiError && failure.status === 401) setStatus('unauthenticated')
        setCatalog({
          connection, models: emptyCatalog,
          status: {
            state: 'error',
            message: signal.aborted ? '连接模型列表超时，请稍后重试。'
              : failure instanceof Error ? failure.message : '模型列表获取失败。',
          },
        })
      })
    return () => controller.abort()
  }, [connection, status, modelRefresh])

  // A cold start only observes a known run. Never repeat POST after an ambiguous failure.
  useEffect(() => {
    if (!historyReady || status !== 'authenticated' || modelStatus.state !== 'ready' || !connection.client.supportsDurableRuns || abortRef.current) return
    const c = conversations.find(item => {
      const pending = lastPending(item)
      return pending?.durableRunId && !attemptedResume.current.has(pending.durableRunId) && item.modelProviderId === providerScope
    })
    const m = c && lastPending(c)
    if (!c || !m?.durableRunId) return
    const id = m.durableRunId
    attemptedResume.current.add(id)
    const controller = new AbortController()
    abortRef.current = controller
    durableObserver.current = { id, conversationId: c.id, client: connection.client }
    setError(null); setStreamingId(c.id); setStreaming(true)
    // Absolute replay from zero, never append to locally checkpointed partials.
    const prefix = m.content.slice(0, Math.max(0, m.durablePrefixChars ?? 0))
    startStream(m.id, prefix, m.reasoning ?? '', m.sources ?? [], m.researchSteps ?? [])
    let text = '', reasoning = ''
    const batcher = createRafBatcher(() => {
      if (text) pushStreamText(m.id, text)
      if (reasoning) pushStreamReasoning(m.id, reasoning)
      text = ''; reasoning = ''
    })
    const continuation = prefix ? continuationWriter(prefix, chunk => { text += chunk }) : undefined
    const finish = (complete: boolean, retain: boolean, truncated = false) => {
      continuation?.finish()
      batcher.flush()
      const snap = endStream(m.id)
      if (complete && snap && m.durableCueNonce) {
        const user = c.messages.at(-2)
        if (user?.role === 'user') {
          const extracted = parseMemoryCue(snap.text, m.durableCueNonce, user.content)
          snap.text = extracted.text
          if (extracted.seed && suggestionsEnabled()) publishCue(m.id, { ...extracted.seed, source: { conversationId: c.id, messageId: user.id, at: user.createdAt } })
        }
      }
      setConversations(items => items.map(item => item.id !== c.id ? item : {
        ...item,
        messages: item.messages.map(old => old.id !== m.id ? old : !complete && !retain && old.durableOriginal ? old.durableOriginal : {
          ...old,
          content: snap?.text || old.content,
          reasoning: snap?.reasoning || old.reasoning,
          sources: snap?.sources.length ? snap.sources : old.sources,
          researchSteps: snap?.researchSteps.length ? snap.researchSteps : old.researchSteps,
          durableOriginal: retain ? old.durableOriginal : undefined,
          durableCueNonce: retain ? old.durableCueNonce : undefined,
          incomplete: !complete,
          truncated: !complete && truncated,
          durablePrefixChars: retain ? old.durablePrefixChars : undefined,
          durableRunId: retain ? id : undefined,
        }),
      }))
    }
    void connection.client.resumeRun(id, e => {
      if (e.type === 'text') {
        if (continuation) continuation.push(e.text)
        else text += e.text
        batcher.schedule()
      } else if (e.type === 'reasoning') {
        reasoning += e.text
        batcher.schedule()
      } else if (e.type === 'research') {
        pushStreamResearchSteps(m.id, researchEventToSteps(e))
      } else if (e.type === 'sources') {
        setStreamSources(m.id, e.sources)
      }
    }, controller.signal).then(() => {
      batcher.flush()
      if (!readStream(m.id).text.trim()) throw new Error('服务器没有可恢复的回答正文。')
      finish(true, false)
    }, failure => {
      const truncated = failure instanceof ApiError && failure.code === 'output_limit'
      const retain = !controller.signal.aborted && !terminalFailure(failure) && !truncated
      finish(false, retain, truncated)
      if (!controller.signal.aborted) {
        setError({
          id: c.id,
          message: truncated
            ? '已达到模型本次输出上限。已保留已生成内容，可点击继续生成。'
            : retain
              ? '暂时未能读取服务器中的回答，可重试恢复。不会重新生成或重复扣费。'
              : '原生成已结束或不可用。已保留本机内容；可以手动重新提问。',
        })
      }
    }).catch(() => { finish(false, false); setError({ id: c.id, message: '服务器未返回完整正文。' }) }).finally(() => {
      batcher.cancel()
      durableObserver.current = null; abortRef.current = null; setStreaming(false); setStreamingId(null)
    })
  }, [conversations, connection, historyReady, modelStatus.state, status, providerScope, resumeTick])

  /* -------------------------------------------------------------- persist */

  const persistHistory = useCallback((history: Conversation[]) => {
    void saveConversations(history).then(
      () => setStorageError(null),
      (failure: unknown) => setStorageError(failure instanceof Error ? failure.message : '对话尚未保存，请保持页面打开。'),
    )
  }, [])

  useEffect(() => {
    saveSettings(settings)
  }, [settings])

  useEffect(() => {
    if (!historyReady || !streaming) return
    let lastHistory: Conversation[] | undefined
    let lastText = ''
    let lastReasoning = ''
    let lastSources: ResearchSource[] | undefined
    let lastSteps: ResearchStep[] | undefined
    function checkpoint() {
      const active = streamCheckpoint.current
      if (!active) return
      const { text, reasoning, sources, researchSteps } = active.read()
      if (
        lastHistory === conversationsRef.current
        && text === lastText
        && reasoning === lastReasoning
        && sources === lastSources
        && researchSteps === lastSteps
      ) return
      lastHistory = conversationsRef.current
      lastText = text
      lastReasoning = reasoning
      lastSources = sources
      lastSteps = researchSteps
      const history = lastHistory.map(conversation => {
        if (!conversation.messages.some(message => message.id === active.id)) return conversation
        return {
          ...conversation,
          messages: conversation.messages.map(message => message.id !== active.id ? message
            : active.previous ?? {
                ...message,
                content: text || message.content,
                reasoning: reasoning || message.reasoning,
                sources: sources.length ? sources : message.sources,
                researchSteps: researchSteps.length ? researchSteps : message.researchSteps,
              }),
        }
      })
      persistHistory(history)
    }
    function onVisibility() {
      if (document.hidden) checkpoint()
    }
    const timer = window.setInterval(checkpoint, 2500)
    window.addEventListener('pagehide', checkpoint)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('pagehide', checkpoint)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [historyReady, streaming, persistHistory])

  useEffect(() => {
    if (historyReady && !streaming) persistHistory(conversations)
  }, [conversations, historyReady, streaming, persistHistory])

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings(current => ({ ...current, ...patch }))
  }, [])

  const selectProvider = useCallback((id: string) => {
    setActiveProviderId(id)
    saveActiveProviderId(id)
  }, [])

  const saveProvider = useCallback((profile: ProviderProfile) => {
    setProviders(current => {
      const next = current.some(item => item.id === profile.id)
        ? current.map(item => (item.id === profile.id ? profile : item))
        : [...current, profile]
      saveProviders(next)
      return next
    })
    if (!activeProviderIdRef.current) {
      setActiveProviderId(profile.id)
      saveActiveProviderId(profile.id)
    }
  }, [])

  const removeProvider = useCallback((id: string) => {
    setProviders(current => {
      const next = current.filter(item => item.id !== id)
      saveProviders(next)
      if (activeProviderIdRef.current === id) {
        const fallback = next[0]?.id ?? null
        setActiveProviderId(fallback)
        saveActiveProviderId(fallback)
      }
      return next
    })
  }, [])

  const listProviderModels = useCallback((profile: ProviderProfile) =>
    discoverModels(modelConnection(profile), AbortSignal.timeout(12_000)), [])

  const testProvider = useCallback(async (profile: ProviderProfile, model: ModelOption) => {
    let text = ''
    const testClient=modelConnection(profile).client
    if (!profile.modelId) await testClient.models(AbortSignal.timeout(12000))
    await testClient.chat({
      ...(testClient.supportsDurableRuns ? {lumen_run_id:newId(),session_id:newId()}:{}),
      model: model.id,
      provider_protocol: model.protocol,
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      max_tokens: Math.min(model.outputTokens ?? 1024, 1024),
    }, event => { if (event.type === 'text') text += event.text }, AbortSignal.timeout(35_000))
    if (!text.trim()) throw new Error('推理测试未收到正文。')
  }, [])

  const clearRequestMetrics = useCallback(() => {
    setMetrics([])
    try {
      localStorage.removeItem('lumen.metrics.v1')
    } catch {}
  }, [])

  const connectProvider = useCallback(async (apiBaseUrl: string, apiKey: string) => {
    const config = { apiBaseUrl, apiKey }
    const probe = new LumenClient('', { headers: () => providerHeaders(config) })
    const list = await probe.models(AbortSignal.timeout?.(12_000))
    if (!list.length) throw new Error('接口没有返回可选模型。')
    updateSettings(config)
    // Keep the active profile in step with the legacy pair, so the services
    // page and the request headers never disagree.
    const current = activeProviderRef.current
    if (current) {
      const next: ProviderProfile = {
        ...current,
        name: current.name || (apiBaseUrl.trim() ? '自定义接口' : 'OpenCode Go'),
        baseUrl: apiBaseUrl.trim(),
        apiKey: apiKey.trim(),
        kind: apiBaseUrl.trim() ? 'custom' : 'opencode-go',
        protocol: 'auto',
        modelId: undefined,
        updatedAt: Date.now(),
        probe: { ok: true, at: Date.now(), message: `连接成功，发现 ${list.length} 个模型。`, modelCount: list.length },
      }
      setProviders(items => {
        const updated = items.map(item => (item.id === next.id ? next : item))
        saveProviders(updated)
        return updated
      })
    }
  }, [updateSettings])

  const resetSettings = useCallback(() => {
    setSettings(current => ({
      ...DEFAULT_SETTINGS,
      // Appearance resets should not wipe the person's own provider setup.
      apiBaseUrl: current.apiBaseUrl,
      apiKey: current.apiKey,
      reasoningByModel: current.reasoningByModel,
      outputTokenLimit: current.outputTokenLimit,
    }))
  }, [])

  const setModel = useCallback((id: string) => {
    if (abortRef.current || !models.some(item => item.id === id)) return
    const choices = { ...modelChoices, [providerScope]: id }
    setModelChoices(choices)
    saveModelChoices(choices)
    const target = activeIdRef.current
    if (target) {
      setConversations(current =>
        current.map(item =>
          item.id === target ? { ...item, model: id, modelProviderId: providerScope, updatedAt: Date.now() } : item,
        ),
      )
      setError(null)
    }
  }, [modelChoices, models, providerScope])

  const modelLabel = useCallback(
    (id: string) => models.find(item => item.id === id)?.name ?? id,
    [models],
  )

  /* -------------------------------------------------------- conversations */

  const openConversation = useCallback((id: string | null) => {
    activeIdRef.current = id
    setActiveId(id)
  }, [])

  const startConversation = useCallback((seed: Partial<Conversation>, open: boolean) => {
    const selected = selectedModelFor()
    const conversation = makeConversation({ model: selected?.id, modelProviderId: selected ? providerScope : undefined, ...seed })
    setConversations(current => [conversation, ...current])
    if (open) openConversation(conversation.id)
  }, [openConversation, providerScope, selectedModelFor])

  const updateConversation = useCallback((id: string, patch: Partial<Conversation>) => {
    setConversations(current =>
      current.map(item => (item.id === id ? { ...item, ...patch, updatedAt: Date.now() } : item)),
    )
  }, [])

  const branchConversation = useCallback((sourceId: string, messageId: string) => {
    const source = conversationsRef.current.find(item => item.id === sourceId)
    if (!source) return null
    const index = source.messages.findIndex(message => message.id === messageId)
    if (index < 0) return null
    const prefix = source.messages.slice(0, index + 1)
    const branch = makeConversation({
      title: `${source.title} · 分支`,
      model: source.model,
      modelProviderId: source.modelProviderId,
      inferenceRuntime: source.inferenceRuntime,
      messages: prefix.map(message => ({ ...message, durableRunId: undefined, durableCueNonce:undefined, durableOriginal:undefined, durablePrefixChars:undefined, id: newId() })),
      book: source.book,
      branchOrigin: { conversationId: sourceId, messageId },
    })
    window.dispatchEvent(new Event('lumen:flush-iui'))
    try { branchSurfaces(sourceId,branch.id,prefix.map((m,i)=>[m.id,branch.messages[i]!.id] as const),localStorage) } catch {}
    setConversations(current => [branch, ...current])
    openConversation(branch.id)
    return branch.id
  }, [openConversation])

  const deleteConversation = useCallback((id: string) => {
    if (streamingId === id && durableObserver.current) {setError({id,message:'请先停止当前生成，再删除对话。'}); return false}
    if (streamingId === id) abortRef.current?.abort()
    const removed = conversationsRef.current.find(item=>item.id===id)
    window.dispatchEvent(new Event('lumen:flush-iui'))
    if(removed)try{forgetSurfaces(id,removed.messages.map(m=>m.id),localStorage)}catch{}
    setConversations(current => current.filter(item => item.id !== id))
    clearChatDraft(id)
    if (activeIdRef.current === id) openConversation(null)
    return true
  }, [openConversation, streamingId])

  const togglePin = useCallback((id: string) => {
    setConversations(current =>
      current.map(item => (item.id === id ? { ...item, pinned: !isPinned(item) } : item)),
    )
  }, [])

  const clearAll = useCallback(() => {
    if (durableObserver.current) {setError({id:durableObserver.current.conversationId,message:'请先停止当前生成，再清除历史。'}); return false}
    abortRef.current?.abort()
    bookNotes.current = null
    window.dispatchEvent(new Event('lumen:flush-iui'))
    try{for(const c of conversationsRef.current)forgetSurfaces(c.id,c.messages.map(m=>m.id),localStorage)}catch{}
    setConversations([])
    clearChatDraft()
    openConversation(null)
    return true
  }, [openConversation])

  /* --------------------------------------------------------------- stream */

  const run = useCallback(
    async (conversation: Conversation, user: Message, replaceId?: string, resume = false) => {
      if (abortRef.current) return

      const conversationId = conversation.id
      if (modelStatus.state !== 'ready' || !models.length) {
        setError({ id: conversationId, message: '模型列表尚未就绪，请刷新后重试。' })
        return
      }
      const selectedModel = selectedModelFor(conversation)
      if (!selectedModel) {
        setError({ id: conversationId, message: '请先为这个对话选择模型。' })
        return
      }
      const question = modelContent(user)
      const selectedId = selectedModel.id
      const currentSettings = settingsRef.current
      const profile = activeProviderRef.current
      const readingEffort = selectedModel?.reasoningOptions.find(option => option === 'none')
      const savedEffortForLimit = currentSettings.reasoningByModel?.[selectedId]
      const activeEffortForLimit = selectedModel?.reasoningOptions.find(option => option === savedEffortForLimit)
      const reasoningActive = Boolean(
        activeEffortForLimit !== 'none' && (
          activeEffortForLimit
          || selectedModel?.reasoningOptions.some(level => level !== 'none')
          || /deepseek|ling|qwen|kimi|glm|minimax|claude|gemini|gpt-5|gpt-6|o1|o3|o4|r1|thinking|reason/i.test(selectedId)
        ),
      )
      const requestedOutput = resolveOutputLimit(selectedModel, currentSettings.outputTokenLimit, reasoningActive)
      const requestClient = connection.client
      const durable = requestClient.supportsDurableRuns
      if (durable && conversation.book) {
        setError({ id: conversationId, message: '旧书籍和笔记均已保留；本次订阅接入仅用于文本问答，不会自动发送书籍。' }); return
      }
      if (!mayUseRuntime(conversation, durable)) {
        setError({ id: conversationId, message: '推理服务已改变。为避免将旧记录发给另一服务，请新开对话。' }); return
      }
      const controller = new AbortController()
      abortRef.current = controller
      setStreaming(true)
      setStreamingId(conversationId)
      setError(null)

      /* Turn-level accounting. Every field is either measured here or reported
         by the provider; nothing is back-filled with a zero. */
      const turnId = newId()
      const cueNonce = !resume && !replaceId && !conversation.book && currentSettings.generativeUiMode !== 'text-only' && suggestionsEnabled() ? crypto.randomUUID() : undefined
      const turnStartedAt = Date.now()
      let firstEventMs: number | undefined
      let firstTextMs: number | undefined
      let lastTextMs: number | undefined
      let subrequests = 0
      let unreportedSubrequests = 0
      let retryCount = 0
      let noteCacheHit = 0
      let noteCacheEligible = 0
      const usageTotals: { input?: number; output?: number; total?: number; cacheRead?: number; cacheWrite?: number; reasoning?: number } = {}
      let usageReported = false
      let usageSource = ''

      const previousAnswer = conversation.messages.find(message => message.id === replaceId)
      const continuing = resume && previousAnswer?.incomplete && Boolean(previousAnswer.content.trim())
      const answer: Message = continuing && previousAnswer ? previousAnswer : {
        id: newId(),
        role: 'assistant',
        content: '',
        incomplete: true,
        createdAt: Date.now(),
      }
      // A fresh logical inference gets a fresh run id, even if the bubble is reused.
      const runId = durable ? newId() : undefined
      const answerId = answer.id
      const original = previousAnswer && !previousAnswer.incomplete && !continuing
        ? {
            id: previousAnswer.id,
            role: previousAnswer.role,
            content: previousAnswer.content,
            reasoning: previousAnswer.reasoning,
            sources: previousAnswer.sources,
            researchSteps: previousAnswer.researchSteps,
            createdAt: previousAnswer.createdAt,
            blocks: previousAnswer.blocks,
          }
        : undefined
      const durableAnswer = runId ? { ...answer, durableRunId: runId, durableOriginal: original, durableCueNonce: cueNonce, durablePrefixChars: continuing ? answer.content.length : undefined } : answer
      if (runId) {
        attemptedResume.current.add(runId)
        durableObserver.current = { id: runId, conversationId, client: requestClient }
      }
      const workingHistory = conversationsRef.current.map(item =>
        item.id === conversationId
          ? {
              ...item,
              model: selectedId,
              modelProviderId: providerScope,
              messages: [...item.messages.filter(message => message.id !== replaceId), durableAnswer],
              updatedAt: Date.now(),
            }
          : item,
      )
      conversationsRef.current = workingHistory
      setConversations(workingHistory)

      let answerStarted = false
      let receivedAnswer = false
      let failureCode: string | undefined
      let failedRequestId: string | undefined
      // The answer text streams into an external store; the conversation is
      // updated once, when the request ends.
      startStream(
        answerId,
        continuing ? answer.content : '',
        continuing ? (answer.reasoning ?? '') : '',
        continuing ? (answer.sources ?? []) : [],
        continuing ? (answer.researchSteps ?? []) : [],
      )
      streamCheckpoint.current = {
        id: answerId,
        read: () => readStream(answerId),
        previous: !runId && previousAnswer && !previousAnswer.incomplete ? previousAnswer : undefined,
      }
      const chat = async (body: Record<string, unknown>, signal: AbortSignal, streamAnswer: boolean) => {
        let report: UsageReport | null = null
        subrequests += 1
        const subStartedAt = Date.now()
        let output = ''
        let reasoning = ''
        const batcher = createRafBatcher(() => {
          if (output) pushStreamText(answerId, output)
          if (reasoning) pushStreamReasoning(answerId, reasoning)
          output = ''
          reasoning = ''
        })
        function appendText(text: string) {
          output += text
          if (streamAnswer) {
            receivedAnswer ||= Boolean(text.trim())
            batcher.schedule()
          }
        }
        const continuation = streamAnswer && continuing ? continuationWriter(answer.content, appendText) : undefined

        try {
          const savedEffort = currentSettings.reasoningByModel?.[selectedId]
          const effort = selectedModel?.reasoningOptions.find(option => option === savedEffort)
          await requestClient.chat({
            ...body, model: selectedId, session_id: conversationId,
            ...(runId && streamAnswer ? { lumen_run_id: runId } : {}),
            provider_protocol: selectedModel?.protocol,
            reasoning_effort: streamAnswer ? effort : readingEffort,
          }, event => {
            firstEventMs ??= Date.now() - turnStartedAt
            if (event.type === 'usage') {
              const input = event.input
              const outputTokens = event.output
              const total = event.total ?? (input !== undefined && outputTokens !== undefined ? input + outputTokens : undefined)
              if (input !== undefined && outputTokens !== undefined && total !== undefined) report = { input, output: outputTokens, total }
              const extra = event as {
                cacheReadInput?: number; cacheWriteInput?: number; reasoningOutput?: number; source?: string
              }
              usageReported = true
              usageSource ||= extra.source ?? 'worker.usage'
              if (input !== undefined) usageTotals.input = (usageTotals.input ?? 0) + input
              if (outputTokens !== undefined) usageTotals.output = (usageTotals.output ?? 0) + outputTokens
              if (total !== undefined) usageTotals.total = (usageTotals.total ?? 0) + total
              if (typeof extra.cacheReadInput === 'number') usageTotals.cacheRead = (usageTotals.cacheRead ?? 0) + extra.cacheReadInput
              if (typeof extra.cacheWriteInput === 'number') usageTotals.cacheWrite = (usageTotals.cacheWrite ?? 0) + extra.cacheWriteInput
              if (typeof extra.reasoningOutput === 'number') usageTotals.reasoning = (usageTotals.reasoning ?? 0) + extra.reasoningOutput
            } else if (event.type === 'text') {
              if (streamAnswer && !answerStarted && /\S/.test(event.text)) {
                answerStarted = true
                setReadingProgress(null)
                firstTextMs ??= Date.now() - turnStartedAt
              }
              if (streamAnswer) lastTextMs = Date.now() - turnStartedAt
              if (continuation) continuation.push(event.text)
              else appendText(event.text)
            } else if (streamAnswer && event.type === 'reasoning') {
              reasoning += event.text
              batcher.schedule()
            } else if (streamAnswer && event.type === 'research') {
              setReadingProgress(null)
              pushStreamResearchSteps(answerId, researchEventToSteps(event))
            } else if (streamAnswer && event.type === 'sources') {
              setStreamSources(answerId, event.sources)
            }
          }, signal)
          return output
        } finally {
          continuation?.finish()
          if (streamAnswer) batcher.flush()
          else batcher.cancel()
          if (!report) unreportedSubrequests += 1
          else if (Date.now() - subStartedAt < 0) unreportedSubrequests += 1
          setUsage(recordUsage(report))
        }
      }

      try {
        if (runId) await saveConversations(workingHistory) // persist the recovery handle before dispatch
        const transcript = conversation.messages
          .filter(item => item.id !== replaceId && !item.incomplete && item.content.trim())
        const priorSources = !conversation.book ? collectPriorSources(transcript) : []
        // A compaction only changes what is *sent*: the transcript on screen and
        // in storage keeps every message.
        const compacted = await usableSnapshot(
          conversation.activeCompactId, conversationId, conversation.messages,
        )
        const compactedIds = new Set(compacted?.coveredMessageIds ?? [])
        const historyTurns = transcript
          .filter(item => !compactedIds.has(item.id))
          .map(item => ({
            role: item.role,
            content: continuing && item.id === user.id
              ? continuationQuestion(question, answer.content, selectedModel?.contextTokens) : modelContent(item),
            reasoning_content: item.reasoning,
          }))
        const messages = attachContinuity(historyTurns, compacted?.summary)
        const modelLimit = selectedModel?.outputTokens ?? Infinity
        let maxOutput = requestedOutput === undefined ? undefined : Math.min(requestedOutput, modelLimit)
        const uiMode = currentSettings.generativeUiMode ?? 'auto'
        // Only a final answer may use opted-in memory. Reading/compaction/retries
        // never learn privately or persist the augmented input in the transcript.
        const writeAnswer = async (system?: string, splitInsteadOfRetry?: (failure: unknown) => boolean) => {
          setReadingProgress({ stage: 'answer', done: 0, total: 0 })
          await retryModel(
            () => {
              answerStarted = false
              // Reread before EACH attempted send: deletion/revocation while a
              // retry was waiting applies even to this in-flight conversation.
              const personalContext = !resume && !conversation.book ? contextForTurn(user.content, providerScope, selectedId) : undefined
              return chat({
                messages,
                reply_profile: 'knowledge-v1',
                system,
                ...(!conversation.book ? { web_tools: true } : {}),
                ...(priorSources.length ? { prior_sources: priorSources } : {}),
                ...(personalContext ? { personal_context: personalContext } : {}),
                ...(cueNonce ? { memory_cue: cueNonce } : {}),
                ...(uiMode !== 'text-only' ? { generative_ui_mode: uiMode } : {}),
                max_tokens: maxOutput,
              }, controller.signal, true)
            },
            controller.signal,
            {
              canRetry: failure => !runId && !answerStarted && !splitInsteadOfRetry?.(failure),
              onRetry: () => {
                retryCount += 1
                setReadingProgress({ stage: 'retry', done: 0, total: 0 })
              },
            },
          )
          if (!receivedAnswer) {
            throw new Error(continuing ? '模型没有续写出新的正文，已保留原回答。' : '模型没有返回可阅读的正文。')
          }
        }
        const bookRecord = conversation.book
        if (bookRecord) {
          const book = await getBook(bookRecord)
          if (!book) throw new Error('本设备没有这本书的正文，请重新上传 EPUB。')
          const context = selectedModel?.contextTokens
          const window = context ?? 16_384
          const history = messages.map(item => item.content + (item.reasoning_content ?? '')).join('\n')
          const available = Math.floor(window * .9) - new TextEncoder().encode(history).length - 1500
          const readingLimit = available - Math.max(3000, Math.min(48_000, Math.floor(available / 2)))
          if (readingLimit < 16) throw new Error('上下文空间不足，请清理对话历史或选择上下文更大的模型。')
          const bookOutput = Math.min(maxOutput ?? 8_192, modelLimit, readingLimit)
          maxOutput = bookOutput
          // The cache key covers everything that can change the notes: content
          // hash, scope, provider, model, protocol, effort, question and budget.
          // Loaded on the first book request: reading is not on the start-up path.
          const { createPersistentNoteCache, questionHash, rangeHash } = await import('@/lib/readingCache')
          const [contentHash, scopeHash, askHash] = await Promise.all([
            digestOf(book.chapters.map((chapter, index) => ({ id: String(index), content: chapter.text }))),
            Promise.resolve(rangeHash(book.chapters, bookRecord.focusChapter ?? null)),
            questionHash(question),
          ])
          const key = JSON.stringify([
            book.meta.id, contentHash, scopeHash,
            profile?.id ?? 'legacy', selectedId, selectedModel?.protocol ?? '',
            readingEffort ?? 'default', askHash, bookOutput,
          ])
          if (bookNotes.current?.key !== key) {
            const stats = { hits: 0, misses: 0 }
            bookNotes.current = {
              key,
              notes: createPersistentNoteCache(stats),
              forceBatches: false,
              stats,
            }
          }
          const reading = bookNotes.current
          const prepareBook = () => bookContext({
            meta: book.meta,
            chapters: book.chapters,
            focus: bookRecord.focusChapter,
            question,
            history,
            knownContext: context,
            maxOutput: bookOutput,
            modelOutput: selectedModel?.outputTokens,
            progress: setReadingProgress,
            signal: controller.signal,
            notesCache: reading.notes,
            forceBatches: reading.forceBatches,
            parallelism: /(?:^|-)free$/i.test(selectedId) ? 1 : 2,
            onNoteCache: ({ hit }) => {
              noteCacheEligible += 1
              if (hit) noteCacheHit += 1
            },
            callModel: (prompt, options, signal) => chat({
              system: options.system,
              messages: [{ role: 'user', content: prompt }],
              max_tokens: options.maxTokens,
            }, signal, false),
          })
          const selection = await prepareBook()
          const shouldSplit = (failure: unknown) => !answerStarted && selection.mode === 'direct'
            && failure instanceof ApiError
            && (failure.code === 'context_limit' || (selection.system.length > 32_000
              && (failure.code === 'upstream_timeout' || failure.code === 'upstream_interrupted')))
          try {
            await writeAnswer(selection.system, shouldSplit)
          } catch (failure) {
            if (!shouldSplit(failure)) throw failure
            reading.forceBatches = true
            const reduced = await prepareBook()
            await writeAnswer(reduced.system)
          }
        } else {
          if (maxOutput !== undefined && selectedModel.contextTokens) {
            const promptReserve = plannedOverhead(uiMode !== 'text-only')
            const input = messages.reduce((total, message) =>
              total + estimateTokens(message.content + (message.reasoning_content ?? '')) + 10, promptReserve)
            maxOutput = Math.min(maxOutput, selectedModel.contextTokens - input)
            if (maxOutput < 16) throw new Error('估计当前上下文空间不足。可先在对话选项中预览并应用摘要，或新开对话。')
          }
          await writeAnswer()
        }
        // Commit the streamed text once, in a single update.
        const final = endStream(answerId)
        if (final && cueNonce) {
          const extracted = parseMemoryCue(final.text, cueNonce, user.content)
          if (extracted.seed && suggestionsEnabled()) publishCue(answerId, { ...extracted.seed, source: { conversationId, messageId: user.id, at: user.createdAt } })
          final.text = extracted.text
        }
        setConversations(current => current.map(item => item.id !== conversationId ? item : {
          ...item,
          messages: item.messages.map(message => message.id === answerId
            ? {
                ...message,
                content: final?.text ?? message.content,
                reasoning: final?.reasoning || message.reasoning,
                sources: final?.sources.length ? final.sources : message.sources,
                researchSteps: final?.researchSteps.length ? final.researchSteps : message.researchSteps,
                incomplete: false,
                truncated: false,
                durableRunId: undefined,
                durablePrefixChars: undefined,
                durableCueNonce: undefined,
                durableOriginal: undefined,
              }
            : message),
        }))
      } catch (failure) {
        const cause = failure instanceof Error && failure.cause instanceof ApiError ? failure.cause : failure
        failureCode = cause instanceof ApiError ? (cause.code ?? 'error') : 'error'
        failedRequestId = cause instanceof ApiError ? cause.requestId : undefined
        if (cause instanceof ApiError && cause.status === 401) setStatus('unauthenticated')
        if (!controller.signal.aborted) {
          setError({
            id: conversationId,
            message:
              (failure instanceof Error
                ? failure.message
                : '请求失败。') + (!runId && previousAnswer && !previousAnswer.incomplete
                ? ' 已保留上一次的完整回答。'
                : receivedAnswer || continuing ? ' 已保留已生成的正文。' : ''),
          })
        }
        const partial = endStream(answerId)
        const keepHandle = Boolean(runId && !controller.signal.aborted && !terminalFailure(cause) && failureCode !== 'output_limit')
        setConversations(current => current.map(item => item.id !== conversationId ? item : {
          ...item,
          messages: !keepHandle && previousAnswer && !continuing && (!previousAnswer.incomplete || !receivedAnswer)
            ? item.messages.map(message => message.id === answerId ? previousAnswer : message)
            : item.messages
                .filter(message => message.id !== answerId || keepHandle || (partial?.text ?? message.content).trim())
                .map(message => message.id === answerId
                  ? {
                      ...message,
                      durableRunId: keepHandle ? runId : undefined,
                      durableOriginal: keepHandle ? original : undefined,
                      durableCueNonce: keepHandle ? cueNonce : undefined,
                      content: partial?.text ?? message.content,
                      reasoning: partial?.reasoning || message.reasoning,
                      sources: partial?.sources.length ? partial.sources : message.sources,
                      researchSteps: partial?.researchSteps.length ? partial.researchSteps : message.researchSteps,
                      truncated: failureCode === 'output_limit',
                    }
                  : message),
        }))
      } finally {
        // Safety net: a canceled request can skip both branches above.
        endStream(answerId)
        const status: RequestStatus = controller.signal.aborted
          ? 'canceled'
          : receivedAnswer
            ? (failureCode ? 'incomplete' : 'completed')
            : 'failed'
        const usage: NormalizedUsage = {
          inputTotal: usageTotals.input,
          outputTotal: usageTotals.output,
          total: usageTotals.total,
          cacheReadInput: usageTotals.cacheRead,
          cacheWriteInput: usageTotals.cacheWrite,
          reasoningOutput: usageTotals.reasoning,
          providerReported: usageReported,
          source: usageSource || 'provider.unreported',
        }
        setMetrics(appendMetrics({
          id: turnId,
          logicalTurnId: turnId,
          conversationId,
          modelId: selectedId,
          providerId: profile?.id ?? 'legacy',
          startedAt: turnStartedAt,
          status,
          firstEventMs,
          firstTextMs,
          lastTextMs,
          totalMs: Date.now() - turnStartedAt,
          usage,
          subrequests,
          unreportedSubrequests,
          noteCacheHit,
          noteCacheEligible,
          retryCount,
          failureCode,
          requestId: failedRequestId,
        }))
        durableObserver.current = null
        streamCheckpoint.current = null
        abortRef.current = null
        setReadingProgress(null)
        setStreamingId(null)
        setStreaming(false)
      }
    },
    [models, modelStatus, connection, providerScope, selectedModelFor],
  )

  const send = useCallback(
    async (text: string, quote?: string) => {
      const trimmed = text.trim()
      if (!trimmed || abortRef.current || modelStatus.state !== 'ready' || !models.length) return

      const existing = activeIdRef.current
        ? conversationsRef.current.find(item => item.id === activeIdRef.current)
        : undefined
      if (existing && !mayUseRuntime(existing, connection.client.supportsDurableRuns)) {
        setError({id:existing.id,message:'推理服务已改变。请新开对话，旧历史不会自动发送。'});return
      }
      if (existing && lastPending(existing)) {
        setError({id:existing.id,message:'上次生成仍待恢复，请先恢复该回答。'});return
      }
      const selected = selectedModelFor(existing)
      if (!selected) return

      const userMessage: Message = {
        id: newId(),
        role: 'user',
        content: trimmed,
        quote,
        createdAt: Date.now(),
      }

      // First message in a fresh conversation: the record has to exist before
      // streaming starts, and it cannot be read back out of state yet, so it is
      // built here and inserted in the same update that carries the message.
      const conversation: Conversation = existing
        ? {
            ...existing,
            inferenceRuntime: existing.inferenceRuntime ?? (connection.client.supportsDurableRuns ? 'antigravity' as const : undefined),
            title: existing.messages.length ? existing.title : deriveTitle(trimmed),
            messages: [...existing.messages, userMessage],
            updatedAt: Date.now(),
          }
        : {
            ...makeConversation({ model: selected.id, modelProviderId: providerScope, inferenceRuntime: connection.client.supportsDurableRuns ? 'antigravity' : undefined }),
            title: deriveTitle(trimmed),
            messages: [userMessage],
          }

      conversationsRef.current = existing
        ? conversationsRef.current.map(item => (item.id === conversation.id ? conversation : item))
        : [conversation, ...conversationsRef.current]
      setConversations(conversationsRef.current)
      openConversation(conversation.id)

      await run(conversation, userMessage)
    },
    [openConversation, run, models, modelStatus, providerScope, selectedModelFor, connection],
  )

  const stop = useCallback(async () => {
    const d = durableObserver.current
    const controller = abortRef.current
    if (d) {
      try { await d.client.cancelRun(d.id) }
      catch { setError({id:d.conversationId,message:'尚未确认服务器停止；请恢复连接后重试。'});return }
    }
    controller?.abort()
  }, [])

  const repeatAnswer = useCallback(async (resume: boolean) => {
    const conversation = conversationsRef.current.find(item => item.id === activeIdRef.current)
    if (!conversation) return
    const lastUser = [...conversation.messages].reverse().find(item => item.role === 'user')
    if (!lastUser) return
    const last = conversation.messages.at(-1)
    if(lastPending(conversation) && last?.durableRunId) {
      attemptedResume.current.delete(last.durableRunId); setResumeTick(v=>v+1); return
    }
    if (resume && (last?.role !== 'assistant' || !last.incomplete || !last.content.trim())) return
    await run(conversation, lastUser, last?.role === 'assistant' ? last.id : undefined, resume)
  }, [run])
  const retry = useCallback(() => repeatAnswer(false), [repeatAnswer])
  const continueAnswer = useCallback(() => repeatAnswer(true), [repeatAnswer])

  /** Point a conversation at an approved snapshot, or clear the pointer. */
  const applyCompact = useCallback((snapshotId: string | null) => {
    const target = activeIdRef.current
    if (!target) return
    setConversations(current => current.map(item => item.id === target
      ? { ...item, activeCompactId: snapshotId ?? undefined, updatedAt: Date.now() }
      : item))
  }, [])

  /**
   * Ask the model for a summary of a history prefix. This costs tokens and the
   * UI says so before calling. A failure leaves `activeCompactId` untouched.
   */
  const generateCompact = useCallback(async (keepRecent: number) => {
    const conversation = conversationsRef.current.find(item => item.id === activeIdRef.current)
    if (!conversation) return { ok: false as const, error: '没有打开的对话。' }
    if (abortRef.current) return { ok: false as const, error: '正在生成回答，请先停止。' }
    if(!mayUseRuntime(conversation,connection.client.supportsDurableRuns)) return {ok:false as const,error:'服务已改变，未发送旧记录。'}
    const plan = (await import('@/lib/compact')).planCompaction(
      conversation.messages.map(message => ({ id: message.id, role: message.role, content: message.content })),
      keepRecent,
    )
    if (!plan.coveredMessageIds.length) {
      return { ok: false as const, error: '没有可以压缩的历史；先保留更少的最近轮次。' }
    }
    const covered = conversation.messages.filter(message => plan.coveredMessageIds.includes(message.id))
    if (!covered.length) return { ok: false as const, error: '找不到要压缩的消息。' }
    const transcript = covered
      .map(message => `${message.role === 'user' ? '用户' : '助手'}：${message.content}`)
      .join('\n\n')
    if (transcript.length > 60_000) return { ok:false as const, error:'所选历史超过单次摘要上限，未创建不完整摘要。请保留更多最近消息或从较短的分支开始。' }
    const { COMPACT_PROMPT, saveSnapshot } = await import('@/lib/compact')
    if (abortRef.current || modelStatus.state !== 'ready' || !models.length) {
      return { ok: false as const, error: '请等待当前生成结束并确认模型已连接。' }
    }
    const selectedModel = selectedModelFor(conversation)
    if (!selectedModel) return { ok: false as const, error: '请先为这个对话选择模型。' }
    const controller = new AbortController()
    abortRef.current = controller
    setStreaming(true)
    let summary = ''
    try {
      const compactRunId = connection.client.supportsDurableRuns ? newId() : undefined
      if(compactRunId)durableObserver.current={id:compactRunId,conversationId:conversation.id,client:connection.client}
      await connection.client.chat({
        ...(compactRunId ? {lumen_run_id:compactRunId}:{}),
        model: selectedModel.id,
        provider_protocol: selectedModel?.protocol,
        messages: [{ role: 'user', content: `${COMPACT_PROMPT}\n\n${transcript}` }],
        max_tokens: 1500,
        session_id: conversation.id,
      }, event => {
        if (event.type === 'text') summary += event.text
      }, controller.signal)
      if (!summary.trim()) return { ok: false as const, error: '模型没有返回摘要，未修改上下文设置。' }
      const snapshot = {
        id: newId(),
        conversationId: conversation.id,
        coveredMessageIds: plan.coveredMessageIds,
        summary: summary.trim(),
        sourceDigest: await digestOf(covered),
        modelId: selectedModel.id,
        createdAt: Date.now(),
      }
      await saveSnapshot(snapshot)
      return {
        ok: true as const,
        id: snapshot.id,
        summary: snapshot.summary,
        before: plan.estimatedTokensBefore,
        after: plan.estimatedTokensAfter,
      }
    } catch (failure) {
      return {
        ok: false as const,
        error: failure instanceof Error ? failure.message : '摘要生成失败，未修改上下文设置。',
      }
    } finally {
      durableObserver.current = null
      abortRef.current = null
      setStreaming(false)
    }
  }, [connection, models, modelStatus, selectedModelFor])

  const confirmCompact = useCallback(async (id: string) => {
    const { getSnapshot, saveSnapshot } = await import('@/lib/compact')
    const snapshot = await getSnapshot(id)
    if (!snapshot) return false
    await saveSnapshot({ ...snapshot, approvedAt: Date.now() })
    applyCompact(id)
    return true
  }, [applyCompact])

  /* ----------------------------------------------------------------- auth */

  const signIn = useCallback(
    async (token: string) => {
      try {
        await client.signIn(token)
        setStatus('authenticated')
        return null
      } catch (failure) {
        return failure instanceof Error ? failure.message : '登录失败。'
      }
    },
    [client],
  )

  const setSyncCode = useCallback((code: string) => {
    setSyncCodeState(code)
    if (code) localStorage.setItem(KEYS.syncCode, code)
    else localStorage.removeItem(KEYS.syncCode)
  }, [])

  const value: LumenContextValue = {
    status: historyReady ? status : 'checking',
    retrySession: useCallback(() => {
      setStatus('checking')
      setSessionAttempt(attempt => attempt + 1)
    }, []),
    settings,
    updateSettings,
    connectProvider,
    resetSettings,
    providers,
    activeProvider,
    acpAvailable,
    selectProvider,
    saveProvider,
    removeProvider,
    listProviderModels,
    testProvider,
    metrics,
    clearRequestMetrics,
    models,
    modelStatus,
    refreshModels: useCallback(() => setModelRefresh(n => n + 1), []),
    model,
    setModel,
    modelLabel,
    conversations,
    activeId,
    active,
    openConversation,
    startConversation,
    updateConversation,
    branchConversation,
    deleteConversation,
    togglePin,
    clearAll,
    storageError,
    streaming,
    streamingId,
    readingProgress,
    error: error?.id === activeId ? error.message : null,
    clearError: useCallback(() => setError(null), []),
    send,
    stop,
    retry,
    continueAnswer,
    applyCompact,
    generateCompact,
    confirmCompact,
    usage,
    signIn,
    syncCode,
    setSyncCode,
  }

  return <LumenContext.Provider value={value}>{children}</LumenContext.Provider>
}
