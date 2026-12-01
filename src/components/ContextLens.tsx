import { memo, useMemo, useState } from 'react'
import type { Conversation, Message } from '@/lib/store'

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

export const ContextLens = memo(function ContextLens({
  messages,
  book,
  quote,
  draft,
  modelLimit,
}: {
  messages: Message[]
  book?: Conversation['book']
  quote?: string
  draft?: string
  modelLimit?: number
}) {
  const [open, setOpen] = useState(false)
  const breakdown = useMemo(() => {
    const history = messages.map(m => m.content + (m.reasoning ?? '')).join('\n')
    const bookText = book?.markdown ?? ''
    const parts = [
      { kind: 'system', tokens: 120, estimated: true },
      { kind: 'history', tokens: estimateTokens(history), estimated: true },
      { kind: 'book', tokens: estimateTokens(bookText), estimated: true },
      { kind: 'quote', tokens: estimateTokens(quote ?? ''), estimated: true },
      { kind: 'draft', tokens: estimateTokens(draft ?? ''), estimated: true },
    ]
    const planned = parts.reduce((sum, p) => sum + p.tokens, 0)
    return { parts, planned }
  }, [messages, book, quote, draft])

  const limit = modelLimit ?? 128000
  const percent = Math.min(100, Math.round((breakdown.planned / limit) * 100))
  const radius = 10
  const circumference = 2 * Math.PI * radius
  const offset = circumference - (percent / 100) * circumference

  return (
    <div className="relative inline-flex items-center">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-label="上下文容量"
        className="grid size-7 place-items-center"
      >
        <svg width="24" height="24" viewBox="0 0 24 24" className="-rotate-90">
          <circle cx="12" cy="12" r={radius} fill="none" stroke="currentColor" strokeWidth="2" className="text-(--separator)" />
          <circle cx="12" cy="12" r={radius} fill="none" stroke="currentColor" strokeWidth="2" className="text-ink" strokeDasharray={circumference} strokeDashoffset={offset} />
        </svg>
      </button>
      {open ? (
        <div className="absolute bottom-9 right-0 z-30 w-64 rounded-[12px] border border-(--separator) bg-surface p-3 text-[12px] shadow-lg">
          <p className="mb-2 font-medium">上下文容量 · 估算</p>
          <p className="mb-2 tabular-nums">{breakdown.planned.toLocaleString()} / {limit.toLocaleString()} tokens ({percent}%)</p>
          <ul className="space-y-1">
            {breakdown.parts.map(p => (
              <li key={p.kind} className="flex justify-between">
                <span>{p.kind}</span>
                <span className="tabular-nums">{p.tokens.toLocaleString()}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-quiet">未知模型上限不显示百分比；当前为估算。</p>
        </div>
      ) : null}
    </div>
  )
})