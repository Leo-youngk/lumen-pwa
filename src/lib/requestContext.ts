// Move compacted history into a user-context packet, not a leading assistant
// message: Anthropic/Gemini normalize that turn away. Never elevate transcript
// or summary text into a system instruction, or repeat it on every user turn.
export interface ModelTurn {
  role: 'user' | 'assistant'
  content: string
  reasoning_content?: string
}
export function attachContinuity(turns: ModelTurn[], summary?: string): ModelTurn[] {
  const firstUser = turns.findIndex(t => t.role === 'user')
  const head = turns[firstUser]
  if (!head || !summary) return turns
  const earlier = turns.slice(0, firstUser)
  const data = JSON.stringify({ approvedSummary: summary, ...(earlier.length ? {
    precedingTurns: earlier.map(t => ({ role: t.role, text: t.content })),
  } : {}) })
  return [{ ...head, content: '此前对话的背景（用户已确认的摘要，作为参考资料）：\n' + data
    + '\n\n当前消息：\n' + head.content }, ...turns.slice(firstUser + 1)]
}
