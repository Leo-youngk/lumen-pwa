/** Separate device-only namespace; never part of conversations, sync settings or telemetry. */
export const MEMORY_KEY = 'lumen.personal-memory.v1'
export const KINDS = { preference: '偏好', goal: '长期目标', question: '待弄懂', evidence: '学习证据' } as const
export type MemoryKind = keyof typeof KINDS
export type Source = { conversationId: string; messageId: string; at: number }
export type Memory = { id: string; kind: MemoryKind; topic: string; note: string; updatedAt: number; source?: Source }
export type Grant = { scope: string; model: string; fingerprint: string; origin: string }
type Vault = { v: 1; entries: Memory[]; grant: Grant | null; suggest?: boolean }
export type MemoryInput = Pick<Memory, 'kind' | 'topic' | 'note'> & Partial<Pick<Memory, 'id' | 'source'>>
const empty = (): Vault => ({ v: 1, entries: [], grant: null })
const DAY = 86400000
const MAX_ENTRIES = 128
const expire = (m: Memory) => (m.kind === 'question' || m.kind === 'evidence' ? 180 : 365) * DAY
export const stale = (m: Memory, now = Date.now()) => now - m.updatedAt > expire(m)
const clean = (s: string) => s.trim().normalize('NFKC').toLowerCase()
const str = (s: unknown, max: number): s is string => typeof s === 'string' && !!s.trim() && s.length <= max
const positiveDate = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 8640000000000000 && Number.isSafeInteger(v)
const isKind = (v: unknown): v is MemoryKind => typeof v === 'string' && Object.hasOwn(KINDS, v)
const isSource = (s: Source | undefined): boolean => s === undefined || !!s && str(s.conversationId,128) && str(s.messageId,128) && positiveDate(s.at)
const isMemory = (m: Memory) => !!m && str(m.id, 128) && isKind(m.kind) && str(m.topic, 48) && str(m.note, 360) && positiveDate(m.updatedAt) && isSource(m.source)
const isGrant = (g: Grant) => g && str(g.scope, 128) && str(g.model, 256) && /^[a-f0-9]{64}$/.test(g.fingerprint) && typeof g.origin === 'string' && /^https:\/\/[^/?#@]*$/.test(g.origin)
/** Do not "repair" unknown versions or corrupted storage by overwriting them. */
export function loadVault(storage: Pick<Storage,'getItem'> = localStorage): Vault {
  const raw = storage.getItem(MEMORY_KEY)
  if (raw === null) return empty()
  if (raw.length > 200_000) throw new Error('本机记忆大小异常，已保留原数据。')
  const v = JSON.parse(raw)
  if (v?.v !== 1 || (v.suggest !== undefined && typeof v.suggest !== 'boolean') || !Array.isArray(v.entries) || v.entries.length > MAX_ENTRIES ||
      !v.entries.every(isMemory) || (v.grant !== null && !isGrant(v.grant))) throw new Error('无法识别本机记忆，未覆盖原数据。')
  return v
}
export function upsert(v: Vault, item: MemoryInput, now = Date.now()): Vault {
  const topic = item.topic.trim()
  const note = item.note.trim()
  if (!str(topic, 48) || !str(note, 360) || !isKind(item.kind) || !isSource(item.source)) throw new Error('请填写主题（1–48 字）和内容（1–360 字）。')
  if (item.id && !v.entries.some(e => e.id === item.id)) throw new Error('这条记忆已在其他窗口删除。')
  const dup = v.entries.find(e => e.kind === item.kind && clean(e.topic) === clean(topic) && clean(e.note) === clean(note))
  const previous = v.entries.find(e => e.id === item.id) ?? dup
  if (!previous && v.entries.length >= MAX_ENTRIES) throw new Error('已满 128 条，请先删除不再需要的记忆。')
  const entry: Memory = { id: previous?.id ?? crypto.randomUUID(), kind: item.kind, topic, note, updatedAt: now, source: item.source ?? previous?.source }
  return { ...v, entries: [entry, ...v.entries.filter(e => e.id !== entry.id && e.id !== dup?.id)] }
}
export async function changeVault(fn: (v: Vault) => Vault): Promise<Vault> {
  const run = () => {
    const next = fn(loadVault())
    localStorage.setItem(MEMORY_KEY, JSON.stringify(next))
    window.dispatchEvent(new Event('lumen:personal-memory'))
    return next
  }
  return navigator.locks ? navigator.locks.request(MEMORY_KEY, run) : run()
}
export function setGrant(v: Vault, grant: Grant | null): Vault {
  if (grant && !isGrant(grant)) throw new Error('模型接收方尚未核实。')
  return { ...v, grant }
}
// Match user-chosen topical labels, not generic overlap with every sentence in
// memory. No vector service/model, stop words, or domain-specific term lists.
let segmenter: Intl.Segmenter | null | undefined
const tokens = (text: string) => clean(text).match(/[\p{Script=Han}]{2,}|[\p{Script=Latin}\p{N}][\p{Script=Latin}\p{N}_-]*/gu) ?? []
export function recall(v: Vault, query: string, scope: string, model: string, now = Date.now(), budget = 1200) {
  if (!v.grant || v.grant.scope !== scope || v.grant.model !== model || !query.trim()) return undefined
  const q = clean(query).slice(0, 4096)
  const words = new Set(tokens(q))
  if (segmenter === undefined) segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', {granularity:'word'}) : null
  const lex = segmenter
  const ranked = v.entries.filter(e => !stale(e, now)).map(e => {
    const labels = tokens(e.topic)
    const ts = [...new Set(labels.flatMap(t => lex && /^\p{Script=Han}/u.test(t) ? [t,...Array.from(lex.segment(t), w=>w.segment)] : [t]))].filter(t => t.length > 1)
    const matched = ts.filter(t => /^\p{Script=Han}/u.test(t) ? q.includes(t) : words.has(t))
    return { e, score: matched.length ? matched.length / ts.length + Math.min(32, matched.join('').length) / 100 : 0 }
  }).filter(r => r.score > 0).sort((a,b) => b.score-a.score || b.e.updatedAt-a.e.updatedAt)
  const selected: { kind: string; topic: string; note: string; date: string }[] = []
  const chosenTopics = new Set<string>()
  let bytes = 2
  const encoder = new TextEncoder()
  for (const { e } of ranked) {
    // A newer learning observation supersedes an older one on the same topic.
    const group = (['evidence','question'].includes(e.kind) ? 'learning' : e.kind) + ':' + clean(e.topic)
    if (chosenTopics.has(group)) continue
    const item = { kind: KINDS[e.kind], topic: e.topic, note: e.note, date: new Date(e.updatedAt).toISOString().slice(0,10) }
    const cost = encoder.encode(JSON.stringify(item)).length + 1
    if (bytes + cost > Math.min(1200, budget)) continue
    selected.push(item); chosenTopics.add(group); bytes += cost
    if (selected.length === 3) break
  }
  return selected.length ? { model, fingerprint: v.grant.fingerprint, items: selected } : undefined
}
/** Retrieval errors may not interrupt chat or cause sensitive data to be sent. */
export function suggestionsEnabled() {
  try { return loadVault().suggest === true } catch { return false }
}
export function contextForTurn(query: string, scope: string, model: string) {
  try { return recall(loadVault(), query, scope, model) } catch { return undefined }
}
