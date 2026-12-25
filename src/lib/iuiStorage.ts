import type { StorageLike } from '@open-intelligent-ui/core'

const MAX_STATE_BYTES = 32 * 1024
const MAX_SEND_DATA_CHARS = 800

function storageEntryKey(storageKey: string): string {
  return `iui:${storageKey}`
}

/** Quota- and SSR-safe StorageLike adapter passed into `<IntelligentUI>`. */
export const iuiLocalStorage: StorageLike = {
  getItem(key: string): string | null {
    try {
      if (typeof localStorage === 'undefined') return null
      return localStorage.getItem(key)
    } catch {
      return null
    }
  },
  setItem(key: string, value: string): void {
    try {
      if (typeof localStorage === 'undefined') return
      if (value.length > MAX_STATE_BYTES) return
      localStorage.setItem(key, value)
    } catch {
      // Ignore quota exhaustion or restricted storage environments.
    }
  },
}

/**
 * Read persisted IUI state for a block (`iui:${storageKey}`).
 * Matches the key format used natively by `@open-intelligent-ui/core` Surface.
 */
export function readIuiState(storageKey?: string): Record<string, unknown> | undefined {
  if (!storageKey) return undefined
  const raw = iuiLocalStorage.getItem(storageEntryKey(storageKey))
  if (!raw || raw.length > MAX_STATE_BYTES) return undefined
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Ignore corrupted storage entries.
  }
  return undefined
}

/**
 * Persist IUI state snapshot so sliders/tabs/checkboxes survive reload even
 * when a model omits the `persist` flag on `<state>`.
 */
export function writeIuiState(storageKey: string, state: Record<string, unknown>): void {
  if (!storageKey || !state || typeof state !== 'object' || Array.isArray(state)) return
  try {
    const serialized = JSON.stringify(state)
    if (serialized.length > MAX_STATE_BYTES) return
    iuiLocalStorage.setItem(storageEntryKey(storageKey), serialized)
  } catch {
    // Non-serializable state or storage error; keep in-memory state working.
  }
}

/** Allow only explicit `https:`, `http:`, or `mailto:` links; block `javascript:`, `data:`, `vbscript:`, etc. */
export function isSafeExternalUrl(raw: string): boolean {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false
  if (trimmed.startsWith('//')) return false
  if (!/^(https?:|mailto:)/i.test(trimmed)) return false
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:'
  } catch {
    return false
  }
}

/** Format an IUI `send(text, data?)` action into a clean next-turn user message. */
export function formatSendAction(text: string, data?: unknown): string {
  const clean = typeof text === 'string' ? text.trim() : ''
  if (data === undefined || data === null) return clean
  if (Array.isArray(data) && data.length === 0) return clean
  if (typeof data === 'object' && !Array.isArray(data) && Object.keys(data as Record<string, unknown>).length === 0) {
    return clean
  }
  try {
    const serialized = JSON.stringify(data)
    if (!serialized || serialized === '{}' || serialized === '[]') return clean
    if (clean.includes(serialized)) return clean
    const clipped = serialized.length > MAX_SEND_DATA_CHARS
      ? `${serialized.slice(0, MAX_SEND_DATA_CHARS)}…`
      : serialized
    return clean ? `${clean}\n（参数：${clipped}）` : clipped
  } catch {
    return clean
  }
}

export interface IuiFenceInfo {
  index: number
  body: string
  closed: boolean
}

/** Stamp an in-memory ordinal before Markdown splits its stream into independent
 * syntax trees. Content equality cannot identify two identical experiments.
 * The prefix cannot occur in the input, so ordinary code cannot impersonate UI.
 * The saved Markdown and the original v1 state keys are never rewritten. */
export function prepareIuiFences(source: string) {
  if (!source.includes('iui')) return { source, prefix: '', fences: [] as IuiFenceInfo[] }
  const used = new Set(Array.from(source.matchAll(/iui-lumen-(\d+)z/g), m => m[1]))
  let n = 0
  while (used.has(String(n))) n++
  const prefix = 'iui-lumen-' + n + 'z'
  const lines = source.split('\n')
  const fences: IuiFenceInfo[] = []
  let close: RegExp | undefined, bodyStart = -1
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (close) {
      if (!close.test(line)) continue
      if (bodyStart >= 0) fences.push({ index: fences.length, body: lines.slice(bodyStart, i).join('\n'), closed: true })
      close = undefined; bodyStart = -1
      continue
    }
    const opener = /^( {0,3})(\`{3,}|~{3,})(.*)$/.exec(line)
    if (!opener) continue
    const [, indent, marker, info = ''] = opener
    if (marker![0] === '\`' && info.includes('\`')) continue
    close = new RegExp('^ {0,3}' + marker![0] + '{' + marker!.length + ',}[ \\t\\r]*$')
    if (!/^iui(?:\s|$)/.test(info.trimStart())) continue
    bodyStart = i + 1
    lines[i] = indent + marker! + prefix + fences.length
  }
  if (bodyStart >= 0) fences.push({ index: fences.length, body: lines.slice(bodyStart).join('\n'), closed: false })
  return { source: lines.join('\n'), prefix, fences }
}

export function extractIuiFences(source: string): IuiFenceInfo[] { return prepareIuiFences(source).fences }
