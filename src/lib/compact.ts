/**
 * Manual compaction.
 *
 * A compaction never edits or deletes history. It stores a summary plus the
 * exact message ids it covers, and points the conversation at that snapshot.
 * Revoking only moves the pointer back, so the full transcript stays readable.
 */

import { estimateTokens } from './contextPlan'
import { COMPACT_STORE, indexedTx, openDb } from '@/lib/store'

export interface CompactSnapshot {
  id: string
  conversationId: string
  coveredMessageIds: string[]
  summary: string
  /** Digest of the covered messages; editing them invalidates the snapshot. */
  sourceDigest: string
  modelId: string
  createdAt: number
  approvedAt?: number
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function digestOf(messages: { id: string; content: string }[]): Promise<string> {
  return (await sha256(messages.map(message => `${message.id}:${message.content}`).join('\n'))).slice(0, 32)
}

export async function saveSnapshot(snapshot: CompactSnapshot): Promise<void> {
  const db = await openDb()
  await indexedTx(db, COMPACT_STORE, 'readwrite', store => store.put(snapshot))
}

export async function getSnapshot(id: string): Promise<CompactSnapshot | null> {
  try {
    const db = await openDb()
    const stored = await indexedTx<CompactSnapshot | undefined>(db, COMPACT_STORE, 'readonly', store => store.get(id))
    return stored ?? null
  } catch {
    return null
  }
}

export async function deleteSnapshot(id: string): Promise<void> {
  try {
    const db = await openDb()
    await indexedTx(db, COMPACT_STORE, 'readwrite', store => store.delete(id))
  } catch {}
}

export async function listSnapshots(conversationId: string): Promise<CompactSnapshot[]> {
  try {
    const db = await openDb()
    const all = await new Promise<CompactSnapshot[]>((resolve, reject) => {
      const transaction = db.transaction(COMPACT_STORE, 'readonly')
      const request = transaction.objectStore(COMPACT_STORE).getAll()
      request.onsuccess = () => resolve(request.result as CompactSnapshot[])
      request.onerror = () => reject(request.error)
    })
    return all.filter(item => item.conversationId === conversationId).sort((a, b) => b.createdAt - a.createdAt)
  } catch {
    return []
  }
}

/**
 * A snapshot stops applying when the messages it summarized change, when the
 * conversation branches away from it, or when it does not exist any more.
 */
export async function usableSnapshot(
  id: string | undefined,
  conversationId: string,
  messages: { id: string; content: string }[],
): Promise<CompactSnapshot | null> {
  if (!id) return null
  const snapshot = await getSnapshot(id)
  if (!snapshot) return null
  if (snapshot.conversationId !== conversationId) return null
  if (!snapshot.approvedAt) return null
  const covered = messages.filter(message => snapshot.coveredMessageIds.includes(message.id))
  if (covered.length !== snapshot.coveredMessageIds.length) return null
  const digest = await digestOf(covered)
  if (digest !== snapshot.sourceDigest) return null
  return snapshot
}

export interface CompactPlan {
  coveredMessageIds: string[]
  keptMessages: number
  estimatedTokensBefore: number
  estimatedTokensAfter: number
  estimatedSummaryTokens: number
}

/** Choose a contiguous prefix, keeping the most recent turns in the clear. */
export function planCompaction(
  messages: { id: string; content: string; role: string }[],
  keepRecent = 6,
): CompactPlan {
  const keep = Math.max(0, Math.min(keepRecent, messages.length))
  const covered = messages.slice(0, messages.length - keep)
  // Use the same explicitly approximate estimator as the Context Lens.
  const tokensOf = (items: { content: string }[]) =>
    items.reduce((total, message) => total + estimateTokens(message.content), 0)
  const before = tokensOf(messages)
  const coveredTokens = tokensOf(covered)
  // The summary does not exist yet, so its size is bounded rather than asserted:
  // a quarter of what it replaces, never below 80 and never above 600 tokens.
  const summaryEstimate = covered.length
    ? Math.min(600, Math.max(80, Math.ceil(coveredTokens * 0.25)))
    : 0
  return {
    coveredMessageIds: covered.map(message => message.id),
    keptMessages: keep,
    estimatedTokensBefore: before,
    estimatedTokensAfter: tokensOf(messages.slice(messages.length - keep)) + summaryEstimate,
    estimatedSummaryTokens: summaryEstimate,
  }
}

export const COMPACT_PROMPT = [
  '把下面这段对话压缩成一份可继续对话的摘要。',
  '保留：结论、被否定的方案、仍然有效的约束、具体的数字与名称。',
  '删除：寒暄、重复解释、已经被推翻的中间推理。',
  '不要编造原文里没有的事实。直接输出摘要正文。',
].join('\n')
