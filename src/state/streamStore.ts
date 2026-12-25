/**
 * Live stream text, reasoning, research progress, and sources kept outside React state.
 *
 * A chunk only notifies the one message that is actually streaming. The finished
 * state is committed to the conversation once when the request ends, so persistence
 * and sibling messages never re-render mid-stream.
 */
import type { ResearchSource, ResearchStep } from '@/lib/api'

export interface StreamSnapshot {
  text: string
  reasoning: string
  sources: ResearchSource[]
  researchSteps: ResearchStep[]
}

interface Entry {
  text: string
  reasoning: string
  sources: ResearchSource[]
  researchSteps: ResearchStep[]
  listeners: Set<() => void>
}

const entries = new Map<string, Entry>()

/** Frozen empty snapshot & arrays so missing entries never allocate. */
const EMPTY_SOURCES: ResearchSource[] = []
const EMPTY_STEPS: ResearchStep[] = []
const EMPTY: StreamSnapshot = { text: '', reasoning: '', sources: EMPTY_SOURCES, researchSteps: EMPTY_STEPS }

function notify(entry: Entry): void {
  for (const listener of entry.listeners) listener()
}

export function startStream(
  id: string,
  text = '',
  reasoning = '',
  sources: ResearchSource[] = [],
  researchSteps: ResearchStep[] = [],
): void {
  entries.set(id, {
    text,
    reasoning,
    sources: sources.length ? [...sources] : EMPTY_SOURCES,
    researchSteps: researchSteps.length ? [...researchSteps] : EMPTY_STEPS,
    listeners: new Set(),
  })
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

export function pushStreamResearchSteps(id: string, steps: ResearchStep[]): void {
  const entry = entries.get(id)
  if (!entry || !steps.length) return
  const next = entry.researchSteps === EMPTY_STEPS ? [] : [...entry.researchSteps]
  for (const step of steps) {
    if (step.phase === 'done') {
      // Replace the matching in-progress step from the same round/tool if present
      const pendingIdx = next.findIndex(s => s.round === step.round && s.phase === 'start' && s.tool === step.tool)
      if (pendingIdx >= 0) next[pendingIdx] = step
      else next.push(step)
    } else {
      next.push(step)
    }
  }
  entry.researchSteps = next.slice(-24)
  notify(entry)
}

export function setStreamSources(id: string, sources: ResearchSource[]): void {
  const entry = entries.get(id)
  if (!entry || !Array.isArray(sources)) return
  entry.sources = sources.length ? sources.slice(0, 24) : EMPTY_SOURCES
  notify(entry)
}

/** Current text, or null when this message is not streaming. */
export function readStreamText(id: string): string | null {
  return entries.get(id)?.text ?? null
}

export function readStreamReasoning(id: string): string | null {
  return entries.get(id)?.reasoning ?? null
}

export function readStreamSources(id: string): ResearchSource[] | null {
  return entries.get(id)?.sources ?? null
}

export function readStreamResearchSteps(id: string): ResearchStep[] | null {
  return entries.get(id)?.researchSteps ?? null
}

export function readStream(id: string): StreamSnapshot {
  const entry = entries.get(id)
  if (!entry) return EMPTY
  return {
    text: entry.text,
    reasoning: entry.reasoning,
    sources: entry.sources,
    researchSteps: entry.researchSteps,
  }
}

export function subscribeStream(id: string, listener: () => void): () => void {
  const entry = entries.get(id)
  if (!entry) return () => {}
  entry.listeners.add(listener)
  return () => { entry.listeners.delete(listener) }
}

/** Remove the entry; returns the final snapshot so the caller can commit it. */
export function endStream(id: string): StreamSnapshot | null {
  const entry = entries.get(id)
  if (!entry) return null
  entries.delete(id)
  for (const listener of entry.listeners) listener()
  return {
    text: entry.text,
    reasoning: entry.reasoning,
    sources: entry.sources === EMPTY_SOURCES ? [] : entry.sources,
    researchSteps: entry.researchSteps === EMPTY_STEPS ? [] : entry.researchSteps,
  }
}

export function activeStreamCount(): number {
  return entries.size
}
