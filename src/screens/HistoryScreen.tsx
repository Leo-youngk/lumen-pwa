import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { Icon, Tile } from '@/components/Icon'
import { NavigationBar } from '@/components/NavigationBar'
import { groupByDay } from '@/lib/time'
import { isPinned, sortConversations } from '@/lib/store'
import { useLumen } from '@/state/LumenContext'
import { buildIndex, search as runSearch, type SearchIndex } from '@/lib/search'
import { cn } from '@/lib/cn'

export function HistoryScreen({ onBack, onOpen, onNew, onJump }: {
  onBack: () => void
  onOpen: (id: string, messageId?: string | null) => void
  onNew: () => void
  onJump?: (conversationId: string, messageId: string | null) => void
}) {
  const { conversations } = useLumen()
  const [query, setQuery] = useState('')
  const deferred = useDeferredValue(query.trim())
  const groups = useMemo(() => groupByDay(sortConversations(conversations)), [conversations])

  const searching = Boolean(deferred)
  const [snapshot, setSnapshot] = useState<{ source: typeof conversations; index: SearchIndex } | null>(null)
  // This view is lazy. Don't index while chatting or retain deleted conversations
  // in a stale global index. Typing another character doesn't rebuild the index.
  useEffect(() => {
    if (!searching) { setSnapshot(null); return }
    let cancelled = false
    void buildIndex(conversations, undefined, () => cancelled).then(index => {
      if (!cancelled) setSnapshot({ source: conversations, index })
    })
    return () => { cancelled = true }
  }, [conversations, searching])
  const index = snapshot?.source === conversations ? snapshot.index : null
  const building = searching && !index
  const hits = useMemo(() => index && deferred ? runSearch(index, deferred) : [], [index, deferred])

  return (
    <div className="flex h-full min-h-0 flex-col">
      <NavigationBar
        title="对话"
        onBack={onBack}
        trailing={
          <button
            type="button"
            onClick={onNew}
            className="h-11 px-2 text-[16px] font-semibold text-brand-ink active:opacity-50"
          >
            新建
          </button>
        }
      />

      <label className="mx-auto flex h-9 w-[calc(100%-2rem)] max-w-[680px] items-center gap-2 rounded-[10px] bg-field px-2.5">
        <Icon name="search" size={16} className="text-quiet" />
        <input
          type="search"
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder="搜索标题、正文或书名"
          aria-label="搜索对话"
          className="w-full bg-transparent text-[16px] outline-none placeholder:text-quiet"
        />
      </label>

      <div className="scroll-pane min-h-0 flex-1 overscroll-contain">
        {deferred ? (
          <div className="mx-auto max-w-[680px] px-4 py-4">
            {building ? (
              <p role="status" className="px-1 py-2 text-[13px] text-quiet">正在建立本地索引…</p>
            ) : null}
            {hits.length ? (
              <ul className="overflow-hidden rounded-[16px] bg-surface hairline-t hairline-b">
                {hits.map((hit, index) => (
                  <li key={`${hit.conversationId}-${hit.messageId ?? hit.source}`} className={cn(index > 0 && 'border-t border-(--separator)')}>
                    <button
                      type="button"
                      onClick={() => (onJump ?? onOpen)(hit.conversationId, hit.messageId)}
                      className="flex min-h-[56px] w-full flex-col gap-1 px-3.5 py-2.5 text-left active:bg-(--separator)"
                    >
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-[15px] leading-tight">{hit.conversationTitle}</span>
                        <span className="shrink-0 text-[11.5px] text-quiet">
                          {{ title: '标题', book: '书名', message: '正文' }[hit.source]}
                        </span>
                      </span>
                      <span className="line-clamp-2 text-[13px] leading-snug text-quiet">{hit.snippet}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : building ? null : (
              <p className="px-1 py-6 text-center text-[14px] text-quiet">没有匹配的内容</p>
            )}
          </div>
        ) : groups.length ? (
          <div className="mx-auto max-w-[680px] px-4 py-4">
            {groups.map(group => (
              <section key={group.label} className="mb-5">
                <h2 className="section-label mb-2 px-1">{group.label}</h2>
                <ul className="overflow-hidden rounded-[16px] bg-surface hairline-t hairline-b">
                  {group.items.map((conversation, index) => {
                    const pinned = isPinned(conversation)
                    return (
                      <li key={conversation.id} className={cn(index > 0 && 'border-t border-(--separator)')}>
                        <button
                          type="button"
                          onClick={() => onOpen(conversation.id)}
                          className="flex min-h-[56px] w-full items-center gap-3 px-3.5 py-2 text-left active:bg-(--separator)"
                        >
                          <Tile icon={pinned ? 'pin' : 'chat'} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[16px] leading-tight">{conversation.title}</span>
                            <span className="mt-0.5 block truncate text-[13px] leading-tight text-quiet">
                              {formatWhen(conversation.updatedAt)} · {conversation.messages.length} 条消息
                            </span>
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </section>
            ))}
          </div>
        ) : (
          <p className="px-8 pt-12 text-center text-[15px] text-quiet">还没有对话</p>
        )}
      </div>
    </div>
  )
}

function formatWhen(timestamp: number): string {
  const diff = Date.now() - timestamp
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`
  const date = new Date(timestamp)
  return `${date.getMonth() + 1}月${date.getDate()}日`
}
