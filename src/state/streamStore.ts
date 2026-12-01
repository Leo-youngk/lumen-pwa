/**
 * Live stream text, kept outside React state.
 *
 * Before this existed, every streamed chunk replaced the whole conversation
 * array and re-rendered the chat screen with all of its messages. On a long
 * conversation that is hundreds of elements rebuilt per chunk, which is where
 * the visible stutter came from.
 *
 * Now a chunk only notifies the one message that is actually streaming. The
 * finished text is committed to the conversation exactly once, when the request
 * ends, so persistence and every other consumer see a single update.
 */

export interface StreamSnapshot {
  text: string
  reasoning: string
}

interface Entry {
  text: string
  reasoning: string
  listeners: Set<() => void>
}

const entries = new Map<string, Entry>()

/** Frozen empty snapshot so a missing entry never allocates. */
const EMPTY: StreamSnapshot = { text: '', reasoning: '' }

function notify(entry: Entry): void {
  for (const listener of entry.listeners) listener()
}

export function startStream(id: string, text = '', reasoning = ''): void {
  entries.set(id, { text, reasoning, listeners: new Set() })
}

export function pushStreamText(id: string, chunk: string): void {
  const entry = entries.get(id)
  if (!entry || !chunk) return
  entry.text += chunk
  notify(entry)
}

export function pushStreamReasoning(id: string, chunk: string): void {
  const entry = entries.get(id)
  if (!entry || !chunk) return
  entry.reasoning += chunk
  notify(entry)
}

/** Current text, or null when this message is not streaming. */
export function readStreamText(id: string): string | null {
  return entries.get(id)?.text ?? null
}

export function readStreamReasoning(id: string): string | null {
  return entries.get(id)?.reasoning ?? null
}

export function readStream(id: string): StreamSnapshot {
  return entries.get(id) ?? EMPTY
}

export function subscribeStream(id: string, listener: () => void): () => void {
  const entry = entries.get(id)
  if (!entry) return () => {}
  entry.listeners.add(listener)
  return () => { entry.listeners.delete(listener) }
}

/** Remove the entry; returns the final text so the caller can commit it. */
export function endStream(id: string): StreamSnapshot | null {
  const entry = entries.get(id)
  if (!entry) return null
  entries.delete(id)
  for (const listener of entry.listeners) listener()
  return { text: entry.text, reasoning: entry.reasoning }
}

export function activeStreamCount(): number {
  return entries.size
}
