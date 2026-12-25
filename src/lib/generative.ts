import type { ValidatedBlockEnvelope, ComponentType } from '@/lib/store'

export const GENERATIVE_COMPONENTS: ComponentType[] = [
  'lineChart', 'barChart', 'composition', 'simulator', 'relationshipGraph',
  'timeline', 'comparisonTable', 'quiz', 'choice', 'flowchart', 'checklist', 'flashcards',
]

const MAX_BLOCK_BYTES = 32 * 1024
const MAX_BLOCKS = 8

function safeKey(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0 && !['__proto__', 'prototype', 'constructor'].includes(value)
}

export function validateEnvelope(raw: unknown): ValidatedBlockEnvelope | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (obj.version !== 1) return null
  if (!safeKey(obj.id)) return null
  if (typeof obj.type !== 'string' || !GENERATIVE_COMPONENTS.includes(obj.type as ComponentType)) return null
  if (typeof obj.fallback !== 'string' || obj.fallback.length === 0) return null
  if (typeof obj.props !== 'object' || obj.props === null || Array.isArray(obj.props)) return null
  // Reject dangerous keys anywhere in props.
  const serialized = JSON.stringify(obj.props)
  if (serialized.length > MAX_BLOCK_BYTES) return null
  if (/__proto__|prototype|constructor/.test(serialized)) return null
  const initialState = obj.initialState
  if (initialState !== undefined) {
    if (typeof initialState !== 'object' || initialState === null || Array.isArray(initialState)) return null
  }
  return {
    version: 1,
    id: String(obj.id),
    type: obj.type as ComponentType,
    props: obj.props,
    fallback: obj.fallback,
    initialState: initialState as ValidatedBlockEnvelope['initialState'],
  }
}

export type AnswerSegment =
  | { kind: 'markdown'; text: string }
  | { kind: 'ui'; envelope: ValidatedBlockEnvelope }

export function splitAnswerContent(source: string): AnswerSegment[] {
  const segments: AnswerSegment[] = []
  const regex = /```lumen-ui\s*\n([\s\S]*?)\n```/g
  let cursor = 0
  let match: RegExpExecArray | null
  let blocks = 0
  while ((match = regex.exec(source)) !== null) {
    if (match.index > cursor) {
      const text = source.slice(cursor, match.index)
      if (text.trim()) segments.push({ kind: 'markdown', text })
    }
    if (blocks < MAX_BLOCKS) {
      try {
        const parsed = JSON.parse(match[1] ?? '{}')
        const envelope = validateEnvelope(parsed)
        if (envelope) {
          segments.push({ kind: 'ui', envelope })
          blocks += 1
        } else {
          segments.push({ kind: 'markdown', text: match[0] })
        }
      } catch {
        segments.push({ kind: 'markdown', text: match[0] })
      }
    } else {
      segments.push({ kind: 'markdown', text: match[0] })
    }
    cursor = match.index + match[0].length
  }
  if (cursor < source.length) {
    const tail = source.slice(cursor)
    if (tail.trim()) segments.push({ kind: 'markdown', text: tail })
  }
  if (segments.length === 0 && source.trim()) segments.push({ kind: 'markdown', text: source })
  return segments
}

export function componentEnabled(settings: { generativeUiMode?: string; generativeUiComponents?: Record<string, boolean> } | undefined, type: ComponentType): boolean {
  if (!settings || settings.generativeUiMode === 'text-only') return false
  return settings.generativeUiComponents?.[type] !== false
}

/**
 * Parse the body of a `lumen-ui` fence. Returns null while the JSON is still
 * arriving or when the payload fails validation.
 */
export function parseUiBlock(body: string): ValidatedBlockEnvelope | null {
  if (!body.trim()) return null
  try {
    return validateEnvelope(JSON.parse(body))
  } catch {
    return null
  }
}

function plainIuiText(body: string): string {
  const cleaned = body
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<(?:state|derive|query|divider|spacer|icon)\b[^>]*\/?>/gi, '')
    .replace(/\{#(?:if|each)[^}]*\}/g, '')
    .replace(/\{:(?:else)[^}]*\}/g, '')
    .replace(/\{\/(?:if|each)\}/g, '')
    .replace(/\{@const[^}]*\}/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\{[^{}]*\}/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return cleaned || '[交互组件]'
}

/**
 * Readable text for an answer: UI blocks become their declared fallback or
 * readable text extracted from `iui` markup, so a copied answer never contains
 * raw JSON or raw markup tags.
 */
export function plainAnswerText(source: string): string {
  const withIuiReplaced = source.replace(/```iui[^\n]*\n([\s\S]*?)\n?```/g, (_, body: string) => plainIuiText(body))
  return splitAnswerContent(withIuiReplaced)
    .map(segment => (segment.kind === 'markdown' ? segment.text : segment.envelope.fallback))
    .join('\n\n')
    .trim()
}