/**
 * Context planning.
 *
 * One estimator feeds both the Context Lens and the request that is actually
 * sent, so the percentage a person sees is the percentage of the prompt the
 * Worker will receive. When a model's limit is unknown the plan says so instead
 * of inventing a denominator.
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

/**
 * Four UTF-8 characters per token is the conservative estimate used for CJK and
 * Latin alike. It is not a tokenizer; every part is therefore flagged
 * `estimated` and the UI never presents it as an exact count.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0
  return Math.ceil(text.length / 4)
}

const SYSTEM_OVERHEAD = 120

export function estimateBreakdown({
  messages,
  book,
  quote,
  draft,
  modelLimit,
  outputReserve,
  compactSummary,
}: {
  messages: Message[]
  book?: Conversation['book']
  quote?: string
  draft?: string
  modelLimit?: number
  outputReserve?: number
  compactSummary?: string
}): ContextBreakdown {
  const historyTokens = messages.reduce(
    (total, message) => total + estimateTokens(message.content) + estimateTokens(message.reasoning ?? ''), 0)
  const parts: ContextPart[] = [
    { kind: 'system', tokens: SYSTEM_OVERHEAD, estimated: true },
    { kind: 'history', tokens: historyTokens, estimated: true },
  ]
  // Only the size of the stored book is known; the actual selection is decided
  // by the reading planner at send time.
  const bookTokens = book?.charCount ? Math.ceil(book.charCount / 4) : 0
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
    estimateMethod: '按 4 个字符 ≈ 1 token 估算（未使用模型 tokenizer）',
    scope: '当前会话',
    fits,
  }
}
