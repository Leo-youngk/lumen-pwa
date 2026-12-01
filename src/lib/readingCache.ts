/**
 * Persistent reading-note cache.
 *
 * The previous build kept notes in an in-memory `Map`, so every reload paid for
 * the same batches again. This module persists only the model's *notes* — never
 * a copy of the book text — keyed by a canonical hash of everything that can
 * change the answer.
 *
 * A hit requires: same book content hash, same chapter range, same provider and
 * model, same protocol, same reading effort, same prompt version, same question
 * (or another task the notes were explicitly generated for), same output
 * budget. Anything else misses.
 */

import { indexedTx, openDb, NOTE_STORE } from '@/lib/store'

export const PROMPT_VERSION = 'lumen-notes-v1'
/** Entries are eligible for reuse for a week; after that the model is asked again. */
export const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const MAX_ENTRIES = 400

export interface NoteCacheKeyParts {
  bookId: string
  contentHash: string
  rangeHash: string
  providerId: string
  modelId: string
  protocol?: string
  readingEffort?: string
  questionHash: string
  outputBudget: number
  language?: string
}

interface StoredNote {
  key: string
  value: string
  createdAt: number
  usedAt: number
  bytes: number
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Canonical JSON: keys sorted so an equivalent object always hashes the same.
 * The order of an object literal must never decide whether a cache hit happens.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
}

export async function noteCacheKey(parts: NoteCacheKeyParts): Promise<string> {
  return sha256(canonicalJson({ promptVersion: PROMPT_VERSION, ...parts }))
}

/** Hash of a question, so an unrelated follow-up never reuses old notes. */
export async function questionHash(question: string): Promise<string> {
  return (await sha256(question.replace(/\s+/g, ' ').trim())).slice(0, 32)
}

/** Hash of the selected reading range, so a chapter change invalidates notes. */
export function rangeHash(chapters: { title: string; text: string }[], focus: number | null): string {
  const scope = focus == null ? chapters.map((_, index) => index) : [focus]
  let hash = 0x811c9dc5
  for (const index of scope) {
    const chapter = chapters[index]
    if (!chapter) continue
    const sample = `${index}:${chapter.title.length}:${chapter.text.length}:${chapter.text.slice(0, 64)}`
    for (let i = 0; i < sample.length; i++) {
      hash ^= sample.charCodeAt(i)
      hash = Math.imul(hash, 0x01000193) >>> 0
    }
  }
  return hash.toString(16).padStart(8, '0')
}

async function openNotes(): Promise<IDBDatabase> {
  return openDb()
}

export async function readNote(key: string): Promise<string | null> {
  try {
    const db = await openNotes()
    if (!db.objectStoreNames.contains(NOTE_STORE)) return null
    const stored = await indexedTx<StoredNote | undefined>(db, NOTE_STORE, 'readonly', store => store.get(key))
    if (!stored) return null
    if (Date.now() - stored.createdAt > CACHE_TTL_MS) {
      await deleteNote(key)
      return null
    }
    void touch(key, stored)
    return stored.value
  } catch {
    return null
  }
}

async function touch(key: string, stored: StoredNote): Promise<void> {
  try {
    const db = await openNotes()
    await indexedTx(db, NOTE_STORE, 'readwrite', store => store.put({ ...stored, key, usedAt: Date.now() }))
  } catch {}
}

export async function writeNote(key: string, value: string): Promise<void> {
  try {
    const db = await openNotes()
    await indexedTx(db, NOTE_STORE, 'readwrite', store =>
      store.put({ key, value, createdAt: Date.now(), usedAt: Date.now(), bytes: value.length } satisfies StoredNote))
    void prune()
  } catch {
    // A full disk must not lose the answer that is already being written.
  }
}

export async function deleteNote(key: string): Promise<void> {
  try {
    const db = await openNotes()
    await indexedTx(db, NOTE_STORE, 'readwrite', store => store.delete(key))
  } catch {}
}

/** Drop the oldest, least recently used entries once the cache grows past its cap. */
async function prune(): Promise<void> {
  try {
    const db = await openNotes()
    const all = await new Promise<StoredNote[]>((resolve, reject) => {
      const transaction = db.transaction(NOTE_STORE, 'readonly')
      const request = transaction.objectStore(NOTE_STORE).getAll()
      request.onsuccess = () => resolve(request.result as StoredNote[])
      request.onerror = () => reject(request.error)
    })
    if (all.length <= MAX_ENTRIES) return
    const stale = all.sort((a, b) => a.usedAt - b.usedAt).slice(0, all.length - MAX_ENTRIES)
    const transaction = db.transaction(NOTE_STORE, 'readwrite')
    const store = transaction.objectStore(NOTE_STORE)
    for (const entry of stale) store.delete(entry.key)
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
    })
  } catch {}
}

export async function clearNoteCache(): Promise<number> {
  try {
    const db = await openNotes()
    const count = await indexedTx<number>(db, NOTE_STORE, 'readonly', store => store.count())
    await indexedTx(db, NOTE_STORE, 'readwrite', store => store.clear())
    return count
  } catch {
    return 0
  }
}

export async function noteCacheStats(): Promise<{ count: number; bytes: number }> {
  try {
    const db = await openNotes()
    const all = await new Promise<StoredNote[]>((resolve, reject) => {
      const transaction = db.transaction(NOTE_STORE, 'readonly')
      const request = transaction.objectStore(NOTE_STORE).getAll()
      request.onsuccess = () => resolve(request.result as StoredNote[])
      request.onerror = () => reject(request.error)
    })
    const now = Date.now()
    const live = all.filter(entry => now - entry.createdAt <= CACHE_TTL_MS)
    return { count: live.length, bytes: live.reduce((total, entry) => total + (entry.bytes ?? 0), 0) }
  } catch {
    return { count: 0, bytes: 0 }
  }
}

/**
 * A cache that looks like the `Map` `bookContext` already expects, but reads
 * and writes through IndexedDB. Hits and misses are counted so the UI can show
 * a real reuse rate instead of a guess.
 */
export interface NoteCache {
  get(key: string): string | undefined | Promise<string | undefined>
  set(key: string, value: string): unknown
  has?(key: string): boolean
}

export interface NoteStats {
  hits: number
  misses: number
}

export function createPersistentNoteCache(stats: NoteStats): NoteCache {
  const pending = new Map<string, string>()
  return {
    get(key: string) {
      if (pending.has(key)) {
        stats.hits += 1
        return pending.get(key)
      }
      return readNote(key).then(value => {
        if (typeof value === 'string') {
          stats.hits += 1
          return value
        }
        stats.misses += 1
        return undefined
      })
    },
    set(key: string, value: string) {
      pending.set(key, value)
      void writeNote(key, value)
      return this
    },
    has(key: string) {
      return pending.has(key)
    },
  }
}

/* ------------------------------------------------------------------ single flight */

const inFlight = new Map<string, Promise<string>>()

/**
 * De-duplicate identical batch requests that start at the same time. A canceled
 * subscriber does not cancel the shared work for the others, which is what the
 * spec asks for: "取消不错误影响其他订阅者".
 */
export function singleFlight(key: string, run: () => Promise<string>): Promise<string> {
  const existing = inFlight.get(key)
  if (existing) return existing
  const task = run().finally(() => {
    if (inFlight.get(key) === task) inFlight.delete(key)
  })
  inFlight.set(key, task)
  return task
}

export function singleFlightSize(): number {
  return inFlight.size
}
