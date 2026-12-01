/**
 * Request-level metrics.
 *
 * Every number here is either reported by the provider or measured locally on
 * this device. Nothing is inferred from string length and nothing is filled in
 * with a zero to make a chart look complete: an unreported field stays
 * `undefined` so the UI can print "供应商未提供".
 */

export interface NormalizedUsage {
  inputTotal?: number
  outputTotal?: number
  total?: number
  cacheReadInput?: number
  cacheWriteInput?: number
  reasoningOutput?: number
  providerReported: boolean
  /** Which protocol produced these numbers, e.g. `chat-completions.prompt_tokens`. */
  source: string
}

export type RequestStatus = 'completed' | 'failed' | 'canceled' | 'incomplete'

export interface RequestMetrics {
  id: string
  logicalTurnId: string
  conversationId: string
  modelId: string
  providerId: string
  startedAt: number
  status: RequestStatus
  firstEventMs?: number
  firstTextMs?: number
  lastTextMs?: number
  totalMs?: number
  usage: NormalizedUsage
  subrequests: number
  unreportedSubrequests: number
  noteCacheHit?: number
  noteCacheEligible?: number
  retryCount: number
  failureCode?: string
  requestId?: string
}

const METRICS_KEY = 'lumen.metrics.v1'
const MAX_RECORDS = 500

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function loadMetrics(): RequestMetrics[] {
  const stored = readJson<unknown>(METRICS_KEY, [])
  if (!Array.isArray(stored)) return []
  return stored.filter((item): item is RequestMetrics =>
    Boolean(item) && typeof item === 'object'
    && typeof (item as RequestMetrics).id === 'string'
    && typeof (item as RequestMetrics).startedAt === 'number')
}

export function appendMetrics(record: RequestMetrics): RequestMetrics[] {
  const next = [...loadMetrics(), record].slice(-MAX_RECORDS)
  try {
    localStorage.setItem(METRICS_KEY, JSON.stringify(next))
  } catch {
    // The history is a convenience; losing a record must not fail a request.
  }
  return next
}

export function clearMetrics(): void {
  try {
    localStorage.removeItem(METRICS_KEY)
  } catch {}
}

export interface UsageAggregate {
  requests: number
  completed: number
  failed: number
  canceled: number
  incomplete: number
  reportedRequests: number
  unreportedRequests: number
  input?: number
  output?: number
  total?: number
  cacheReadInput?: number
  cacheWriteInput?: number
  reasoningOutput?: number
  /** Only over requests that reported both a cache read and an input total. */
  cacheHitRate?: number
  cacheCoverage?: number
  firstTextMs?: number
  tokensPerSecond?: number
  successRate?: number
  /** Local reading-note cache, tracked separately from provider prompt cache. */
  noteCacheHits: number
  noteCacheEligible: number
}

function sum(values: (number | undefined)[]): number | undefined {
  const known = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
  if (!known.length) return undefined
  return known.reduce((total, value) => total + value, 0)
}

export function aggregate(records: RequestMetrics[]): UsageAggregate {
  const ended = records
  const completed = ended.filter(r => r.status === 'completed').length
  const failed = ended.filter(r => r.status === 'failed').length
  const canceled = ended.filter(r => r.status === 'canceled').length
  const incomplete = ended.filter(r => r.status === 'incomplete').length
  const reported = ended.filter(r => r.usage.providerReported)
  const unreported = ended.filter(r => !r.usage.providerReported)

  const cacheComparable = ended.filter(r =>
    typeof r.usage.cacheReadInput === 'number' && typeof r.usage.inputTotal === 'number' && r.usage.inputTotal > 0)
  const cacheReadSum = sum(cacheComparable.map(r => r.usage.cacheReadInput))
  const cacheInputSum = sum(cacheComparable.map(r => r.usage.inputTotal))

  // Speed uses the span in which text was actually produced, not the whole
  // request, so a slow first byte cannot inflate or deflate the rate.
  const speedSamples = ended.map(record => {
    if (typeof record.usage.outputTotal !== 'number') return undefined
    if (typeof record.firstTextMs !== 'number' || typeof record.lastTextMs !== 'number') return undefined
    const span = record.lastTextMs - record.firstTextMs
    if (span <= 0) return undefined
    return { tokens: record.usage.outputTotal, seconds: span / 1000 }
  }).filter((sample): sample is { tokens: number; seconds: number } => Boolean(sample))
  const speedTokens = sum(speedSamples.map(s => s.tokens))
  const speedSeconds = sum(speedSamples.map(s => s.seconds))

  const firstText = ended
    .map(r => r.firstTextMs)
    .filter((value): value is number => typeof value === 'number' && value >= 0)

  return {
    requests: ended.length,
    completed,
    failed,
    canceled,
    incomplete,
    reportedRequests: reported.length,
    unreportedRequests: unreported.length,
    input: sum(ended.map(r => r.usage.inputTotal)),
    output: sum(ended.map(r => r.usage.outputTotal)),
    total: sum(ended.map(r => r.usage.total)),
    cacheReadInput: sum(ended.map(r => r.usage.cacheReadInput)),
    cacheWriteInput: sum(ended.map(r => r.usage.cacheWriteInput)),
    reasoningOutput: sum(ended.map(r => r.usage.reasoningOutput)),
    cacheHitRate: cacheReadSum !== undefined && cacheInputSum ? cacheReadSum / cacheInputSum : undefined,
    cacheCoverage: ended.length ? cacheComparable.length / ended.length : undefined,
    firstTextMs: firstText.length ? firstText.reduce((a, b) => a + b, 0) / firstText.length : undefined,
    tokensPerSecond: speedTokens !== undefined && speedSeconds ? speedTokens / speedSeconds : undefined,
    successRate: ended.length ? completed / ended.length : undefined,
    noteCacheHits: ended.reduce((total, r) => total + (r.noteCacheHit ?? 0), 0),
    noteCacheEligible: ended.reduce((total, r) => total + (r.noteCacheEligible ?? 0), 0),
  }
}

export function filterByRange(records: RequestMetrics[], range: '7d' | '30d' | 'all'): RequestMetrics[] {
  if (range === 'all') return records
  const days = range === '7d' ? 7 : 30
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000
  return records.filter(record => record.startedAt >= cutoff)
}

export interface SeriesBucket {
  key: string
  label: string
  input: number
  output: number
}

/** Group per-model totals for the stacked bar chart. */
export function byModel(records: RequestMetrics[]): SeriesBucket[] {
  const map = new Map<string, SeriesBucket>()
  for (const record of records) {
    const key = record.modelId || '未知模型'
    const bucket = map.get(key) ?? { key, label: key, input: 0, output: 0 }
    bucket.input += record.usage.inputTotal ?? 0
    bucket.output += record.usage.outputTotal ?? 0
    map.set(key, bucket)
  }
  return [...map.values()].sort((a, b) => (b.input + b.output) - (a.input + a.output))
}

export function formatPercent(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '未知'
  return `${(value * 100).toFixed(1)}%`
}

export function formatMs(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '未知'
  return value >= 1000 ? `${(value / 1000).toFixed(2)}s` : `${Math.round(value)}ms`
}

export function formatRate(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '未知'
  return `${value.toFixed(1)} t/s`
}
