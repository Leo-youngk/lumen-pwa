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
import { ApiError, LumenClient, type ModelOption } from '@/lib/api'
import { clearChatDraft } from '@/hooks/useChatDraft'
import { resolveOutputLimit } from '@/lib/modelLimits'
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
import { endStream, pushStreamReasoning, pushStreamText, readStream, startStream } from '@/state/streamStore'
import {
  DEFAULT_SETTINGS,
  KEYS,
  getBook,
  isPinned,
  loadConversations,
  loadModel,
  loadSettings,
  loadSyncCode,
  loadUsage,
  newId,
  recordUsage,
  restoreConversations,
  saveConversations,
  saveModel,
  saveSettings,
  type Conversation,
  type Message,
  type Settings,
  type UsageState,
  type UsageReport,
} from '@/lib/store'

type Status = 'checking' | 'authenticated' | 'unauthenticated' | 'unavailable'

/** Index shape, redeclared so the search module stays out of the shell bundle. */
export interface SearchIndexLike {
  entries: unknown[]
  builtAt: number
  size: number
}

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

function modelConnection(profile: Pick<ProviderProfile, 'baseUrl' | 'apiKey' | 'protocol' | 'modelId'> | null, legacyHeaders: Record<string, string> = {}): ModelConnection {
  const headers = profile ? providerHeadersFor(profile) : legacyHeaders
  return {
    client: new LumenClient('', { headers: () => headers }),
    manualModel: profile?.modelId ? manualModelOption(profile.modelId, profile.protocol ?? 'auto') : undefined,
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
  selectProvider: (id: string) => void
  saveProvider: (profile: ProviderProfile) => void
  removeProvider: (id: string) => void
  testProvider: (profile: ProviderProfile) => Promise<{ ok: boolean; message: string; count: number }>

  metrics: RequestMetrics[]
  clearRequestMetrics: () => void
  searchIndex: SearchIndexLike | null
  searchStatus: 'idle' | 'building' | 'ready'
  buildSearchIndex: () => void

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
  deleteConversation: (id: string) => void
  togglePin: (id: string) => void
  clearAll: () => void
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
function makeConversation(seed: Partial<Conversation> = {}, fallbackModel = ''): Conversation {
  const now = Date.now()
  return {
    id: seed.id ?? newId(),
    title: seed.title ?? '新对话',
    model: seed.model ?? fallbackModel,
    messages: seed.messages ?? [],
    book: seed.book,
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

export function LumenProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('checking')
  const [sessionAttempt, setSessionAttempt] = useState(0)
  const [settings, setSettings] = useState<Settings>(loadSettings)
  const [conversations, setConversations] = useState<Conversation[]>(loadConversations)
  const [historyReady, setHistoryReady] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [catalog, setCatalog] = useState<ModelCatalog | null>(null)
  const [modelRefresh, setModelRefresh] = useState(0)
  const [model, setModelState] = useState<string>(() => loadModel() || DEFAULT_SETTINGS.defaultModel)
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
  const [metrics, setMetrics] = useState<RequestMetrics[]>(loadMetrics)
  const [searchIndex, setSearchIndex] = useState<SearchIndexLike | null>(null)
  const [searchStatus, setSearchStatus] = useState<'idle' | 'building' | 'ready'>('idle')

  // Refs mirror state so the streaming callbacks and the client header hook
  // read the newest values without being re-created (which would restart the
  // model fetch on every keystroke in Settings).
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const conversationsRef = useRef(conversations)
  conversationsRef.current = conversations
  const activeIdRef = useRef(activeId)
  activeIdRef.current = activeId
  const modelRef = useRef(model)
  modelRef.current = model
  const providersRef = useRef(providers)
  providersRef.current = providers
  const activeProviderIdRef = useRef(activeProviderId)
  activeProviderIdRef.current = activeProviderId
  const abortRef = useRef<AbortController | null>(null)
  const streamCheckpoint = useRef<{ id: string; read: () => { text: string; reasoning: string }; previous?: Message } | null>(null)
  const bookNotes = useRef<{ key: string; notes: NoteCache; forceBatches: boolean; stats: { hits: number; misses: number } } | null>(null)

  const activeProvider = useMemo(
    () => providers.find(item => item.id === activeProviderId) ?? providers[0] ?? null,
    [providers, activeProviderId],
  )
  const activeProviderRef = useRef<ProviderProfile | null>(activeProvider)
  activeProviderRef.current = activeProvider

  const providerId = activeProvider?.id
  const providerBase = activeProvider?.baseUrl
  const providerKey = activeProvider?.apiKey
  const providerProtocol = activeProvider?.protocol
  const providerModel = activeProvider?.modelId
  const legacyBase = activeProvider ? '' : settings.apiBaseUrl
  const legacyKey = activeProvider ? '' : settings.apiKey
  const connection = useMemo(
    () => modelConnection(
      providerId ? { baseUrl: providerBase ?? '', apiKey: providerKey ?? '',
        protocol: providerProtocol, modelId: providerModel } : null,
      providerHeaders({ apiBaseUrl: legacyBase, apiKey: legacyKey }),
    ),
    [providerId, providerBase, providerKey, providerProtocol, providerModel, legacyBase, legacyKey],
  )
  const models = catalog?.connection === connection ? catalog.models : emptyCatalog
  const modelStatus = catalog?.connection === connection ? catalog.status : pendingCatalog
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
    if (status !== 'authenticated') return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)])
    setCatalog({ connection, models: emptyCatalog, status: pendingCatalog })
    discoverModels(connection, signal)
      .then(list => {
        if (controller.signal.aborted) return
        if (!list.length) throw new Error('服务没有返回可用的对话模型。')
        setCatalog({ connection, models: list, status: { state: 'ready' } })
        if (!list.some(item => item.id === modelRef.current)) {
          const preferred = list.find(item => item.id === settingsRef.current.defaultModel) ?? list[0]!
          setModelState(preferred.id)
          saveModel(preferred.id)
        }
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
    function checkpoint() {
      const active = streamCheckpoint.current
      if (!active) return
      const { text, reasoning } = active.read()
      if (lastHistory === conversationsRef.current && text === lastText && reasoning === lastReasoning) return
      lastHistory = conversationsRef.current
      lastText = text
      lastReasoning = reasoning
      const history = lastHistory.map(conversation => {
        if (!conversation.messages.some(message => message.id === active.id)) return conversation
        return {
          ...conversation,
          messages: conversation.messages.map(message => message.id !== active.id ? message
            : active.previous ?? { ...message, content: text || message.content, reasoning: reasoning || message.reasoning }),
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

  // Keep a built index current without rebuilding it on every keystroke.
  useEffect(() => {
    if (!searchIndex || searchStatus !== 'ready') return
    const latest = conversations[0]
    if (!latest) return
    const timer = window.setTimeout(() => {
      void import('@/lib/search').then(module => {
        setSearchIndex(current => (current
          ? module.updateIndex(current as never, {
            id: latest.id,
            title: latest.title,
            updatedAt: latest.updatedAt,
            book: latest.book ? { title: latest.book.title } : undefined,
            messages: latest.messages.map(message => ({ id: message.id, role: message.role, content: message.content })),
          })
          : current))
      }).catch(() => {})
    }, 400)
    return () => window.clearTimeout(timer)
  }, [conversations, searchIndex, searchStatus])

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

  const testProvider = useCallback(async (profile: ProviderProfile) => {
    let count = 0
    try {
      const testConnection = modelConnection(profile)
      const list = await discoverModels(testConnection, AbortSignal.timeout(12_000))
      count = list.length
      const model = list[0]?.protocol === 'gemini' ? list[0] : list.find(item => item.id === modelRef.current) ?? list[0]
      if (!model) throw new Error('服务没有返回可用的对话模型。')
      let text = ''
      await testConnection.client.chat({
        model: model.id,
        provider_protocol: model.protocol,
        messages: [{ role: 'user', content: 'Reply with OK.' }],
        max_tokens: Math.min(model.outputTokens ?? 1024, 1024),
      }, event => { if (event.type === 'text') text += event.text }, AbortSignal.timeout(35_000))
      if (!text.trim()) throw new Error('推理测试未收到正文。')
      return { ok: true, message: `模型 ${model.name} 已成功返回测试回复。`, count }
    } catch (failure) {
      return {
        ok: false,
        message: failure instanceof Error ? failure.message : '连接失败。',
        count,
      }
    }
  }, [])

  const clearRequestMetrics = useCallback(() => {
    setMetrics([])
    try {
      localStorage.removeItem('lumen.metrics.v1')
    } catch {}
  }, [])

  /** Build the local search index off the main thread's critical path. */
  const buildSearchIndex = useCallback(() => {
    setSearchStatus('building')
    const source = conversationsRef.current.map(conversation => ({
      id: conversation.id,
      title: conversation.title,
      updatedAt: conversation.updatedAt,
      book: conversation.book ? { title: conversation.book.title } : undefined,
      messages: conversation.messages.map(message => ({ id: message.id, role: message.role, content: message.content })),
    }))
    // The index code is only needed once someone actually searches.
    void import('@/lib/search')
      .then(module => module.buildIndex(source))
      .then(index => {
        setSearchIndex(index)
        setSearchStatus('ready')
      })
      .catch(() => setSearchStatus('idle'))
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
    setModelState(id)
    saveModel(id)
    const target = activeIdRef.current
    if (target) {
      setConversations(current =>
        current.map(item =>
          item.id === target ? { ...item, model: id, updatedAt: Date.now() } : item,
        ),
      )
    }
  }, [])

  const modelLabel = useCallback(
    (id: string) => models.find(item => item.id === id)?.name ?? id,
    [models],
  )

  /* -------------------------------------------------------- conversations */

  const active = useMemo(
    () => conversations.find(item => item.id === activeId) ?? null,
    [conversations, activeId],
  )

  const openConversation = useCallback((id: string | null) => {
    activeIdRef.current = id
    setActiveId(id)
  }, [])

  const startConversation = useCallback((seed: Partial<Conversation>, open: boolean) => {
    const conversation = makeConversation(seed, modelRef.current)
    setConversations(current => [conversation, ...current])
    if (open) openConversation(conversation.id)
  }, [openConversation])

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
      messages: prefix.map(message => ({ ...message, id: newId() })),
      book: source.book,
      branchOrigin: { conversationId: sourceId, messageId },
    }, modelRef.current)
    setConversations(current => [branch, ...current])
    openConversation(branch.id)
    return branch.id
  }, [openConversation])

  const deleteConversation = useCallback((id: string) => {
    if (streamingId === id) abortRef.current?.abort()
    setConversations(current => current.filter(item => item.id !== id))
    clearChatDraft(id)
    if (activeIdRef.current === id) openConversation(null)
  }, [openConversation, streamingId])

  const togglePin = useCallback((id: string) => {
    setConversations(current =>
      current.map(item => (item.id === id ? { ...item, pinned: !isPinned(item) } : item)),
    )
  }, [])

  const clearAll = useCallback(() => {
    abortRef.current?.abort()
    bookNotes.current = null
    setConversations([])
    clearChatDraft()
    openConversation(null)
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
      const question = modelContent(user)
      let selectedModel = models.find(option => option.id === conversation.model)
        ?? models.find(option => option.id === modelRef.current) ?? models[0]
      let selectedId = selectedModel?.id ?? conversation.model
      const currentSettings = settingsRef.current
      const profile = activeProviderRef.current
      const readingEffort = selectedModel?.reasoningOptions.find(option => option === 'none')
      const requestedOutput = resolveOutputLimit(selectedModel, currentSettings.outputTokenLimit)
      const requestClient = connection.client
      const controller = new AbortController()
      abortRef.current = controller
      setStreaming(true)
      setStreamingId(conversationId)
      setError(null)

      /* Turn-level accounting. Every field is either measured here or reported
         by the provider; nothing is back-filled with a zero. */
      const turnId = newId()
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
      const answerId = answer.id
      setConversations(current =>
        current.map(item =>
          item.id === conversationId
            ? {
                ...item,
                model: selectedId,
                messages: [...item.messages.filter(message => message.id !== replaceId), answer],
                updatedAt: Date.now(),
              }
            : item,
        ),
      )

      let answerStarted = false
      let receivedAnswer = false
      let failureCode: string | undefined
      let failedRequestId: string | undefined
      // The answer text streams into an external store; the conversation is
      // updated once, when the request ends.
      startStream(answerId, continuing ? answer.content : '', continuing ? answer.reasoning : '')
      streamCheckpoint.current = {
        id: answerId,
        read: () => readStream(answerId),
        previous: previousAnswer && !previousAnswer.incomplete ? previousAnswer : undefined,
      }
      const chat = async (body: Record<string, unknown>, signal: AbortSignal, streamAnswer: boolean) => {
        let report: UsageReport | null = null
        subrequests += 1
        const subStartedAt = Date.now()
        let output = ''
        let reasoning = ''
        let flushTimer: number | undefined
        let lastFlushAt = 0
        function flush() {
          window.clearTimeout(flushTimer)
          flushTimer = undefined
          lastFlushAt = performance.now()
          if (output) pushStreamText(answerId, output)
          if (reasoning) pushStreamReasoning(answerId, reasoning)
          output = ''
          reasoning = ''
        }
        function scheduleFlush() {
          if (flushTimer !== undefined) return
          // Re-rendering a growing answer costs far more than a frame, so
          // chunks are coalesced into ~11 updates per second instead of one
          // per animation frame. The first batch goes out immediately so the
          // answer does not appear to stall.
          const gap = lastFlushAt === 0 ? 0 : Math.max(0, 90 - (performance.now() - lastFlushAt))
          flushTimer = window.setTimeout(flush, gap)
        }
        function appendText(text: string) {
          output += text
          if (streamAnswer) {
            receivedAnswer ||= Boolean(text.trim())
            scheduleFlush()
          }
        }
        const continuation = streamAnswer && continuing ? continuationWriter(answer.content, appendText) : undefined

        try {
          const savedEffort = currentSettings.reasoningByModel?.[selectedId]
          const effort = selectedModel?.reasoningOptions.find(option => option === savedEffort)
          await requestClient.chat({
            ...body, model: selectedId, session_id: conversationId,
            provider_protocol: selectedModel?.protocol,
            reasoning_effort: streamAnswer ? effort : readingEffort,
          }, event => {
            firstEventMs ??= Date.now() - turnStartedAt
            if (event.type === 'usage') {
              const input = event.input ?? 0
              const outputTokens = event.output ?? 0
              report = { input, output: outputTokens, total: event.total ?? input + outputTokens }
              const extra = event as {
                cacheReadInput?: number; cacheWriteInput?: number; reasoningOutput?: number; source?: string
              }
              usageReported = true
              usageSource ||= extra.source ?? 'worker.usage'
              usageTotals.input = (usageTotals.input ?? 0) + input
              usageTotals.output = (usageTotals.output ?? 0) + outputTokens
              usageTotals.total = (usageTotals.total ?? 0) + (event.total ?? input + outputTokens)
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
              scheduleFlush()
            }
          }, signal)
          return output
        } finally {
          continuation?.finish()
          if (streamAnswer) flush()
          if (!report) unreportedSubrequests += 1
          else if (Date.now() - subStartedAt < 0) unreportedSubrequests += 1
          setUsage(recordUsage(report))
        }
      }

      try {
        const transcript = conversation.messages
          .filter(item => item.id !== replaceId && !item.incomplete && item.content.trim())
        // A compaction only changes what is *sent*: the transcript on screen and
        // in storage keeps every message.
        const compacted = await usableSnapshot(
          conversation.activeCompactId, conversationId, conversation.messages,
        )
        const compactedIds = new Set(compacted?.coveredMessageIds ?? [])
        const messages = transcript
          .filter(item => !compactedIds.has(item.id))
          .map(item => ({
            role: item.role,
            content: continuing && item.id === user.id
              ? continuationQuestion(question, answer.content, selectedModel?.contextTokens) : modelContent(item),
            reasoning_content: item.reasoning,
          }))
        if (compacted) {
          messages.unshift({
            role: 'assistant' as const,
            content: `【此前对话的摘要】\n${compacted.summary}`,
            reasoning_content: undefined,
          })
        }
        const modelLimit = selectedModel?.outputTokens ?? Infinity
        let maxOutput = requestedOutput === undefined ? undefined : Math.min(requestedOutput, modelLimit)
        const writeAnswer = async (system?: string, splitInsteadOfRetry?: (failure: unknown) => boolean) => {
          setReadingProgress({ stage: 'answer', done: 0, total: 0 })
          await retryModel(
            () => {
              answerStarted = false
              return chat({ messages, system, max_tokens: maxOutput }, controller.signal, true)
            },
            controller.signal,
            {
              canRetry: failure => !answerStarted && !splitInsteadOfRetry?.(failure),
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
          function availableOutput() {
            const budget = resolveOutputLimit(selectedModel, currentSettings.outputTokenLimit)
            if (budget === undefined || !selectedModel?.contextTokens) return budget
            const encoder = new TextEncoder()
            const input = messages.reduce((total, message) =>
              total + encoder.encode(message.content + (message.reasoning_content ?? '')).length + 12, 1024)
            const limit = Math.min(budget, selectedModel.contextTokens - input)
            if (limit < 16) throw new Error('对话历史占用了模型的上下文，请新建对话后重试。')
            return limit
          }
          maxOutput = availableOutput()
          try {
            await writeAnswer()
          } catch (failure) {
            if (connection.manualModel || answerStarted || continuing || controller.signal.aborted
              || !(failure instanceof ApiError) || failure.code !== 'provider_model_unavailable') throw failure
            const replacementIds = selectedId === 'gemini-2.5-flash'
              ? ['gemini-3.5-flash-lite', failure.replacementModel]
              : [failure.replacementModel]
            const replacement = replacementIds
              .map(id => models.find(model => model.id === id && model.id !== selectedId && model.protocol === 'gemini'))
              .find(model => model !== undefined)
            if (!replacement) throw failure
            const unavailableId = selectedId
            selectedModel = replacement
            selectedId = replacement.id
            maxOutput = availableOutput()
            retryCount += 1
            await writeAnswer()
            if (modelRef.current === unavailableId && profile?.id === activeProviderRef.current?.id) {
              setModelState(selectedId)
              saveModel(selectedId)
            }
          }
        }
        // Commit the streamed text once, in a single update.
        const final = endStream(answerId)
        setConversations(current => current.map(item => item.id !== conversationId ? item : {
          ...item,
          model: selectedId,
          messages: item.messages.map(message => message.id === answerId
            ? {
                ...message,
                content: final?.text ?? message.content,
                reasoning: final?.reasoning || message.reasoning,
                incomplete: false,
              }
            : message),
        }))
      } catch (failure) {
        const cause = failure instanceof Error && failure.cause instanceof ApiError ? failure.cause : failure
        failureCode = cause instanceof ApiError ? (cause.code ?? 'error') : 'error'
        failedRequestId = cause instanceof ApiError ? cause.requestId : undefined
        if (cause instanceof ApiError && cause.status === 401) setStatus('unauthenticated')
        if (!controller.signal.aborted) {
          setError({ id: conversationId, message:
            (failure instanceof Error
              ? failure.message
              : '请求失败。') + (previousAnswer && !previousAnswer.incomplete
              ? ' 已保留上一次的完整回答。'
              : receivedAnswer || continuing ? ' 已保留已生成的正文。' : ''),
          })
        }
        const partial = endStream(answerId)
        setConversations(current => current.map(item => item.id !== conversationId ? item : {
          ...item,
          messages: previousAnswer && !continuing && (!previousAnswer.incomplete || !receivedAnswer)
            ? item.messages.map(message => message.id === answerId ? previousAnswer : message)
            : item.messages
                .filter(message => message.id !== answerId || (partial?.text ?? message.content).trim())
                .map(message => message.id === answerId
                  ? {
                      ...message,
                      content: partial?.text ?? message.content,
                      reasoning: partial?.reasoning || message.reasoning,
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
        streamCheckpoint.current = null
        abortRef.current = null
        setReadingProgress(null)
        setStreamingId(null)
        setStreaming(false)
      }
    },
    [models, modelStatus, connection],
  )

  const send = useCallback(
    async (text: string, quote?: string) => {
      const trimmed = text.trim()
      if (!trimmed || abortRef.current || modelStatus.state !== 'ready' || !models.length) return

      const userMessage: Message = {
        id: newId(),
        role: 'user',
        content: trimmed,
        quote,
        createdAt: Date.now(),
      }

      const existing = activeIdRef.current
        ? conversationsRef.current.find(item => item.id === activeIdRef.current)
        : undefined

      // First message in a fresh conversation: the record has to exist before
      // streaming starts, and it cannot be read back out of state yet, so it is
      // built here and inserted in the same update that carries the message.
      const conversation: Conversation = existing
        ? {
            ...existing,
            title: existing.messages.length ? existing.title : deriveTitle(trimmed),
            messages: [...existing.messages, userMessage],
            updatedAt: Date.now(),
          }
        : {
            ...makeConversation({ model: modelRef.current }, modelRef.current),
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
    [openConversation, run, models, modelStatus],
  )

  const stop = useCallback(() => {
    abortRef.current?.abort()
  }, [])

  const repeatAnswer = useCallback(async (resume: boolean) => {
    const conversation = conversationsRef.current.find(item => item.id === activeIdRef.current)
    if (!conversation) return
    const lastUser = [...conversation.messages].reverse().find(item => item.role === 'user')
    if (!lastUser) return
    const last = conversation.messages.at(-1)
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
      .slice(0, 60_000)
    const { COMPACT_PROMPT, saveSnapshot } = await import('@/lib/compact')
    if (abortRef.current || modelStatus.state !== 'ready' || !models.length) {
      return { ok: false as const, error: '请等待当前生成结束并确认模型已连接。' }
    }
    const selectedModel = models.find(option => option.id === conversation.model)
      ?? models.find(option => option.id === modelRef.current) ?? models[0]
    const controller = new AbortController()
    abortRef.current = controller
    setStreaming(true)
    let summary = ''
    try {
      await connection.client.chat({
        model: selectedModel?.id ?? conversation.model,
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
        modelId: selectedModel?.id ?? conversation.model,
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
      abortRef.current = null
      setStreaming(false)
    }
  }, [connection, models, modelStatus])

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
    selectProvider,
    saveProvider,
    removeProvider,
    testProvider,
    metrics,
    clearRequestMetrics,
    searchIndex,
    searchStatus,
    buildSearchIndex,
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
