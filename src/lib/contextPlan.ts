/**
 * Context planning.
 *
 * Estimates aid planning, never stand in for tokenizer counts or provider billing.
 */

import type { Conversation, Message } from '@/lib/store'

export type ContextPartKind =
  | 'system' | 'history' | 'book' | 'quote' | 'compact' | 'ui-schema' | 'draft' | 'other'

export interface ContextPart {
  kind: ContextPartKind
  tokens: number
  estimated: boolean
}

export interface ContextBreakdown {
  modelLimit?: number
  plannedInput: number
  reservedOutput?: number
  parts: ContextPart[]
  estimateMethod: string
  scope: string
  fits: 'yes' | 'no' | 'unknown'
}

/** Cheap, tokenizer-independent heuristic for mixed Chinese/Latin input.
 * Three UTF-8 bytes per token is not a model guarantee, especially for math/code. */
export function estimateTokens(text: string): number {
  return text ? Math.ceil(new TextEncoder().encode(text).length / 3) : 0
}
export function plannedOverhead(ui:boolean):number {
  // Explicit short fixed allowance for formatting, plus approximate UI grammar.
  return ui ? 1500 : 220
}

export function estimateBreakdown({
  messages,
  book,
  quote,
  draft,
  modelLimit,
  outputReserve,
  compactSummary,
  ui = false,
}: {
  messages: Message[]
  book?: Conversation['book']
  quote?: string
  draft?: string
  modelLimit?: number
  outputReserve?: number
  compactSummary?: string
  ui?: boolean
}): ContextBreakdown {
  const historyTokens = messages.filter(m=>!m.incomplete).reduce(
    (total, message) => total + 10 + estimateTokens(message.content) + estimateTokens(message.quote ?? '') + estimateTokens(message.reasoning ?? ''), 0)
  const parts: ContextPart[] = [
    { kind: 'system', tokens: plannedOverhead(ui), estimated: true },
    { kind: 'history', tokens: historyTokens, estimated: true },
  ]
  // Only the size of the stored book is known; the actual selection is decided
  // by the reading planner at send time.
  const bookTokens = book?.charCount ? Math.ceil(book.charCount / 2) : 0
  if (bookTokens) parts.push({ kind: 'book', tokens: bookTokens, estimated: true })
  if (quote) parts.push({ kind: 'quote', tokens: estimateTokens(quote), estimated: true })
  if (compactSummary) parts.push({ kind: 'compact', tokens: estimateTokens(compactSummary), estimated: true })
  if (draft) parts.push({ kind: 'draft', tokens: estimateTokens(draft), estimated: true })

  const plannedInput = parts.reduce((total, part) => total + part.tokens, 0)
  const fits = typeof modelLimit !== 'number' || modelLimit <= 0
    ? 'unknown'
    : plannedInput + (outputReserve ?? 0) <= modelLimit
      ? 'yes'
      : 'no'

  return {
    modelLimit: typeof modelLimit === 'number' && modelLimit > 0 ? modelLimit : undefined,
    plannedInput,
    reservedOutput: outputReserve,
    parts,
    estimateMethod: '文字按 UTF-8 字节数约三比一估算，格式与协议为预留；不等于真实 token 或剩余额度',
    scope: '当前会话',
    fits,
  }
}
