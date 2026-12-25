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
  if (!raw) return undefined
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

/**
 * Single linear pass collecting ` ```iui ` / `~~~iui` fenced blocks so every
 * block receives a deterministic sequential `blockIndex` inside its message.
 */
export function extractIuiFences(source: string): IuiFenceInfo[] {
  if (!source.includes('iui')) return []
  const lines = source.split('\n')
  const fences: IuiFenceInfo[] = []
  let openChar = ''
  let openLength = 0
  let inIui = false
  let buffer: string[] = []

  for (const line of lines) {
    if (!openChar) {
      const opener = /^\s{0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line)
      if (opener) {
        openChar = opener[1]![0]!
        openLength = opener[1]!.length
        const info = (opener[2] ?? '').trim().split(/\s+/)[0] ?? ''
        inIui = info === 'iui'
        buffer = []
      }
      continue
    }
    const closer = new RegExp(`^\\s{0,3}${openChar}{${openLength},}\\s*$`)
    if (closer.test(line)) {
      if (inIui) {
        fences.push({
          index: fences.length,
          body: buffer.join('\n'),
          closed: true,
        })
      }
      openChar = ''
      openLength = 0
      inIui = false
      buffer = []
      continue
    }
    if (inIui) buffer.push(line)
  }

  if (openChar && inIui) {
    fences.push({
      index: fences.length,
      body: buffer.join('\n'),
      closed: false,
    })
  }

  return fences
}
