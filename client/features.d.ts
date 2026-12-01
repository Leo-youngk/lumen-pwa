import type { Chapter } from '../src/lib/store'

export interface ReadingProgress {
  done: number
  total: number
  stage: 'direct' | 'read' | 'merge' | 'answer' | 'retry'
}

/** A synchronous Map or an IndexedDB-backed cache that resolves later. */
export interface NoteCacheLike {
  get(key: string): string | undefined | Promise<string | undefined>
  set(key: string, value: string): unknown
}

export function bookContext(options: {
  meta: { title: string; unreadable?: number; missingSections?: string[] }
  chapters: Chapter[]
  focus?: number | null
  question: string
  history: string
  knownContext?: number
  modelOutput?: number
  maxOutput: number
  callModel: (question: string, options: { system: string; maxTokens: number }, signal: AbortSignal) => Promise<string>
  progress?: (value: ReadingProgress) => void
  signal: AbortSignal
  notesCache?: NoteCacheLike
  forceBatches?: boolean
  parallelism?: number
  onNoteCache?: (result: { hit: boolean; key: string }) => void
}): Promise<{ system: string; selected: number[]; mode: 'direct' | 'batches' }>
