import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Composer } from '@/components/Composer'
import { Icon } from '@/components/Icon'
import { AssistantBubble, UserBubble } from '@/components/Message'
import { NavIconButton, NavigationBar } from '@/components/NavigationBar'
import { useLumen } from '@/state/LumenContext'
import { cn } from '@/lib/cn'
import { useIsTouch } from '@/lib/viewport'
import { useChatDraft } from '@/hooks/useChatDraft'

function answerContainer(node: Node | null) {
  const element = node instanceof Element ? node : node?.parentElement
  return element?.closest('[data-assistant-answer]')
}

/** Old messages are paged in rather than all mounted at once. */
const PAGE_SIZE = 60

type ReadingAnchor = { id: string; inset: number }

// At most 60 messages in the DOM. Binary search finds the first visible item
// without walking/forcing layout on every message during a scroll.
function firstVisibleAnchor(feed: HTMLElement): ReadingAnchor | undefined {
  const nodes = feed.querySelectorAll<HTMLElement>('[data-message-id]')
  const top = feed.getBoundingClientRect().top
  let lo = 0
  let hi = nodes.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (nodes[mid]!.getBoundingClientRect().bottom <= top) lo = mid + 1
    else hi = mid
  }
  const node = nodes[lo]
  return node?.dataset.messageId ? { id: node.dataset.messageId, inset: node.getBoundingClientRect().top - top } : undefined
}

function restoreAnchor(feed: HTMLElement, anchor: ReadingAnchor) {
  const target = feed.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(anchor.id)}"]`)
  if (target) {
    const delta = target.getBoundingClientRect().top - feed.getBoundingClientRect().top - anchor.inset
    if (Math.abs(delta) > 1) feed.scrollTop += delta
  }
}

export interface ChatScreenProps {
  onOpenDrawer: () => void
  onOpenOptions: () => void
  onOpenModels: () => void
  onOpenScope: () => void
  onNew: () => void
  onUpload: (file: File) => void
  importStatus: string
  onSent: () => void
  /** Scroll to this message once the conversation is on screen. */
  jumpRequest?: number
  jumpMessageId?: string | null
}

export function ChatScreen({
  onOpenDrawer,
  onOpenOptions,
  onOpenModels,
  onOpenScope,
  onNew,
  onUpload,
  importStatus,
  onSent,
  jumpMessageId,
  jumpRequest = 0,
}: ChatScreenProps) {
  const {
    active,
    branchConversation,
    send,
    stop,
    retry,
    continueAnswer,
    streaming,
    streamingId,
    readingProgress,
    error,
    clearError,
    settings,
    model,
    modelLabel,
    models,
    modelStatus,
  } = useLumen()

  const touch = useIsTouch()
  const uploading = Boolean(importStatus)
  const conversationKey = active?.id ?? 'home'
  const { text: draft, quote, setText: setDraft, setQuote, clear: clearDraft } = useChatDraft(conversationKey)
  const [draftScope, setDraftScope] = useState(conversationKey)
  const [selection, setSelection] = useState('')
  const input = useRef<HTMLTextAreaElement>(null)
  const feed = useRef<HTMLDivElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [belowFold, setBelowFold] = useState(false)

  const messages = active?.messages ?? []
  // Retain at most one screenful of message *nodes* around a search hit, even
  // in the middle of a very old transcript. null means follow its latest page.
  const positions = useRef(new Map<string, { start: number | null; top: number; stick: boolean; anchor?: ReadingAnchor }>())
  const pinnedAnchor = useRef<ReadingAnchor | undefined>(undefined)
  const wantedJump = jumpMessageId ? `${jumpRequest}:${jumpMessageId}` : ''
  const [windowScope, setWindowScope] = useState({ conversationKey, wantedJump })
  const [pageStart, setPageStart] = useState<number | null>(null)
  const pending = useRef<{ jump?: string; top?: number; bottom?: boolean; anchor?: ReadingAnchor } | null>(null)
  if (windowScope.conversationKey !== conversationKey || windowScope.wantedJump !== wantedJump) {
    setWindowScope({ conversationKey, wantedJump })
    const hit = jumpMessageId ? messages.findIndex(message => message.id === jumpMessageId) : -1
    if (hit >= 0) {
      setPageStart(Math.max(0, hit - Math.floor(PAGE_SIZE / 2)))
      pending.current = { jump: jumpMessageId! }
    } else if (windowScope.conversationKey !== conversationKey) {
      const saved = positions.current.get(conversationKey)
      setPageStart(saved?.start ?? null)
      pending.current = saved && !saved.stick ? { top: saved.top, anchor: saved.anchor } : { bottom: true }
    }
  }
  const start = Math.min(pageStart ?? Infinity, Math.max(0, messages.length - PAGE_SIZE))
  const visible = messages.slice(start, start + PAGE_SIZE)
  const hiddenCount = start
  const newerCount = Math.max(0, messages.length - start - visible.length)
  const generating = streamingId === active?.id
  const modelReady = modelStatus.state === 'ready' && Boolean(model)
  const canRetry = !streaming && !uploading && modelReady
  const canSendIui = !streaming && !uploading && !readingProgress && modelReady
  const handleIuiSend = useCallback((text: string) => {
    if (!canSendIui) return
    goToTail()
    void send(text)
    if (!active) onSent()
  }, [active, canSendIui, onSent, send, pageStart])
  const last = messages.at(-1)
  const canContinue = last?.role === 'assistant' && last.incomplete && Boolean(last.content.trim())
  if (draftScope !== conversationKey) {
    setDraftScope(conversationKey)
    setSelection('')
    setBelowFold(false)
  }
  const progressLabel = !generating ? '' : readingProgress?.stage === 'direct'
    ? '正在发送所选范围内的全部正文…'
    : readingProgress?.stage === 'read'
      ? `已读原文 ${readingProgress.done}/${readingProgress.total} 批`
      : readingProgress?.stage === 'merge'
        ? `正在汇总 ${readingProgress.done}/${readingProgress.total} 批`
        : readingProgress?.stage === 'retry'
          ? '连接暂时中断，正在重试…'
          : readingProgress?.stage === 'answer' ? '正在等待模型回答…' : ''

  const programmaticScroll = useRef(false)
  const lastScrollTop = useRef(0)
  const touchStartY = useRef<number | null>(null)

  // The keyboard, draft, and streamed Markdown can all resize the feed.
  useLayoutEffect(() => {
    const node = feed.current
    const content = transcript.current
    if (!node || !content) return
    const releaseAnchor = () => { pinnedAnchor.current = undefined }
    const pinToBottom = () => {
      const bottom = Math.max(0, node.scrollHeight - node.clientHeight)
      if (Math.abs(node.scrollTop - bottom) > 1) {
        programmaticScroll.current = true
        node.scrollTop = bottom
        lastScrollTop.current = node.scrollTop
        // Clear guard on next microtask/frame after the native scroll event fires.
        queueMicrotask(() => { programmaticScroll.current = false })
      }
    }
    const followLatest = () => {
      if (pinnedAnchor.current) { restoreAnchor(node, pinnedAnchor.current); return }
      if (!stick.current) return
      pinToBottom()
    }
    if (node.dataset.conversation !== String(conversationKey)) {
      releaseAnchor()
      node.dataset.conversation = String(conversationKey)
      stick.current = pending.current?.bottom ?? !pending.current
    }
    followLatest()
    const observer = new ResizeObserver(() => {
      // Pin synchronously when auto-following so streamed lines never overshoot
      // past the bottom edge for 1 frame and snap back.
      followLatest()
    })
    const onWheel = (event: WheelEvent) => {
      releaseAnchor()
      if (event.deltaY < -2) stick.current = false
    }
    const onTouchStart = (event: TouchEvent) => {
      releaseAnchor()
      touchStartY.current = event.touches[0]?.clientY ?? null
    }
    const onTouchMove = (event: TouchEvent) => {
      const startY = touchStartY.current
      const curY = event.touches[0]?.clientY
      if (startY !== null && curY !== undefined && curY - startY > 8) {
        // Finger dragging down -> scrolling upward toward older content.
        stick.current = false
      }
    }
    node.addEventListener('pointerdown', releaseAnchor, { passive: true })
    node.addEventListener('touchstart', onTouchStart, { passive: true })
    node.addEventListener('touchmove', onTouchMove, { passive: true })
    node.addEventListener('wheel', onWheel, { passive: true })
    node.addEventListener('keydown', releaseAnchor)
    observer.observe(node)
    observer.observe(content)
    return () => {
      node.removeEventListener('pointerdown', releaseAnchor)
      node.removeEventListener('touchstart', onTouchStart)
      node.removeEventListener('touchmove', onTouchMove)
      node.removeEventListener('wheel', onWheel)
      node.removeEventListener('keydown', releaseAnchor)
      observer.disconnect()
    }
  }, [conversationKey])

  useEffect(() => {
    let clearTimer: number | undefined
    function onSelectionChange() {
      window.clearTimeout(clearTimer)
      const current = window.getSelection()
      const answer = answerContainer(current?.anchorNode ?? null)
      const valid = current && !current.isCollapsed && answer && feed.current?.contains(answer)
        && answer === answerContainer(current.focusNode)
      if (valid) {
        stick.current = false
        pinnedAnchor.current = undefined
        setSelection(current.toString().trim())
      } else {
        // A touch can dismiss the selection immediately before dispatching its click.
        clearTimer = window.setTimeout(() => setSelection(''), 200)
      }
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      window.clearTimeout(clearTimer)
    }
  }, [conversationKey])

  const onScroll = useCallback(() => {
    const node = feed.current
    if (!node) return
    const curTop = node.scrollTop
    const scrolledUp = curTop < lastScrollTop.current - 4
    lastScrollTop.current = curTop
    if (programmaticScroll.current) {
      setBelowFold(false)
      return
    }
    const distance = node.scrollHeight - curTop - node.clientHeight
    const sel = window.getSelection()
    const selecting = !!sel && !sel.isCollapsed && node.contains(sel.anchorNode)
    // A sudden streamed chunk burst can briefly grow distance > 90px before ResizeObserver pins it;
    // only detach auto-follow when the user actually scrolled up or is selecting text.
    const follow = !selecting && !newerCount && (scrolledUp ? distance < 24 : stick.current || distance < 72)
    stick.current = follow
    setBelowFold(Boolean(newerCount) || (!follow && distance > 180))
    // Only coordinates/IDs, bounded and in memory; never send scroll data upstream.
    const cache = positions.current
    if (!cache.has(conversationKey) && cache.size >= 32) cache.delete(cache.keys().next().value!)
    const anchor = follow ? undefined : firstVisibleAnchor(node)
    // WebKit does not always apply native scroll anchoring when lazy Markdown
    // replaces skeletons above the viewport. Keep the item, not the old pixel.
    pinnedAnchor.current = anchor
    cache.set(conversationKey, { start: pageStart, top: curTop, stick: follow, anchor })
  }, [conversationKey, newerCount, pageStart])

  function goToTail() {
    const node = feed.current
    pinnedAnchor.current = undefined
    pending.current = pageStart !== null ? { bottom: true } : null
    setPageStart(null)
    stick.current = true
    setBelowFold(false)
    if (node) {
      programmaticScroll.current = true
      node.scrollTop = node.scrollHeight
      lastScrollTop.current = node.scrollTop
      queueMicrotask(() => { programmaticScroll.current = false })
    }
  }

  useLayoutEffect(() => {
    const node = feed.current
    const move = pending.current
    if (!node || !move) return
    pending.current = null
    pinnedAnchor.current = move.jump ? { id: move.jump, inset: 12 } : move.anchor
    if (pinnedAnchor.current) {
      stick.current = false
      restoreAnchor(node, pinnedAnchor.current)
    } else {
      stick.current = Boolean(move.bottom) && !newerCount
      programmaticScroll.current = true
      node.scrollTop = move.bottom ? node.scrollHeight : move.top ?? 0
      lastScrollTop.current = node.scrollTop
      queueMicrotask(() => { programmaticScroll.current = false })
    }
    onScroll()
  }, [conversationKey, wantedJump, pageStart, onScroll])

  function changePage(next: number, alignBottom = false) {
    pending.current = alignBottom ? { bottom: true } : { top: 0 }
    stick.current = false
    setPageStart(next >= messages.length - PAGE_SIZE ? null : Math.max(0, next))
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <NavigationBar
        leading={<NavIconButton icon="menu" label="打开对话列表" onClick={() => {
          input.current?.blur()
          onOpenDrawer()
        }} />}
        center={
          <button
            type="button"
            onClick={onOpenModels}
            aria-haspopup="dialog"
            aria-label="选择模型"
            className="inline-flex h-11 max-w-full items-center gap-1.5 rounded-full px-2.5 text-[14px] font-medium text-secondary active:bg-field"
          >
            <span className="min-w-0 truncate">{model ? modelLabel(model) : '选择模型'}</span>
            <Icon name="down" size={12} className="shrink-0 text-quiet" />
          </button>
        }
        trailing={active
          ? <NavIconButton icon="more" label="更多" onClick={onOpenOptions} />
          : <NavIconButton icon="compose" label="新对话" onClick={onNew} />}
      />

      {active ? <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={feed}
          onScroll={onScroll}
          className="scroll-pane min-h-0 flex-1 overscroll-contain"
        >
          <div ref={transcript} className={cn('mx-auto w-full max-w-[680px] pt-2', settings.compactMode ? 'pb-2' : 'pb-4')}>
            {hiddenCount > 0 ? (
              <div className="px-4 pb-2">
                <button
                  type="button"
                  onClick={() => changePage(start - PAGE_SIZE, true)}
                  className="min-h-9 rounded-full bg-field px-3 text-[13px] text-secondary active:opacity-60"
                >
                  显示更早的 {Math.min(PAGE_SIZE, hiddenCount)} 条消息（还有 {hiddenCount} 条）
                </button>
              </div>
            ) : null}
            {visible.map((message, offset) => {
              const index = start + offset
              return message.role === 'user' ? (
                <UserBubble key={message.id} message={message} />
              ) : (
                <AssistantBubble
                  key={message.id}
                  message={message}
                  streaming={generating && index === messages.length - 1}
                  compact={settings.compactMode}
                  fontSize={settings.fontSize}
                  lineHeight={settings.lineHeight}
                  paragraphSpacing={settings.paragraphSpacing}
                  conversationId={active.id}
                  theme={settings.theme}
                  canSend={canSendIui}
                  onSend={handleIuiSend}
                  onRetry={index === messages.length - 1 && canRetry ? retry : undefined}
                  onContinue={index === messages.length - 1 && canRetry && canContinue && !error ? continueAnswer : undefined}
                  onBranch={index === messages.length - 1 ? () => { branchConversation(active!.id, message.id); onSent() } : undefined}
                />
              )
            })}
            {newerCount > 0 ? (
              <button type="button" className="mx-4 my-2 min-h-11 rounded-full bg-field px-3 text-[13px] text-secondary"
                onClick={() => changePage(start + PAGE_SIZE)}>显示后续消息（还有 {newerCount} 条）</button>
            ) : null}
            {generating && progressLabel ? (
              <p role="status" className="px-4 py-2 text-[13px] text-quiet">{progressLabel}</p>
            ) : null}
            {!streaming && !error && messages.at(-1)?.role === 'user' ? (
              <button
                type="button"
                onClick={() => void retry()}
                disabled={!canRetry}
                className="mx-4 my-2 min-h-10 rounded-full bg-field px-4 text-[14px] text-secondary disabled:opacity-40"
              >
                重新发送
              </button>
            ) : null}

            {error ? (
              <div className="mx-4 my-3 rounded-[14px] bg-accent-orange px-3.5 py-3 text-[14px] text-accent-orange-ink">
                <p className="leading-snug">{error}</p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    disabled={!canRetry}
                    onClick={() => {
                      clearError()
                      void (canContinue ? continueAnswer() : retry())
                    }}
                    className="rounded-full bg-white/55 px-3 py-1 text-[13px] font-medium active:opacity-60 disabled:opacity-40"
                  >
                    {canContinue ? '继续生成' : '重试'}
                  </button>
                  <button
                    type="button"
                    onClick={clearError}
                    className="rounded-full px-3 py-1 text-[13px] font-medium opacity-70 active:opacity-40"
                  >
                    关闭
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        {belowFold ? (
          <button
            type="button"
            onClick={goToTail}
            aria-label="滚动到最新消息"
            className={cn(
              'glass-chrome absolute bottom-3 left-1/2 z-10 grid size-9 -translate-x-1/2 place-items-center rounded-full',
              'text-secondary shadow-lg active:scale-95',
            )}
          >
            <Icon name="down" size={17} strokeWidth={2.2} />
          </button>
        ) : null}
      </div> : (
        <div className="grid min-h-0 flex-1 place-items-center overflow-hidden px-4">
          <h1 className="text-center text-[24px] leading-tight font-medium tracking-[-0.01em] text-ink">
            有什么可以帮你？
          </h1>
        </div>
      )}

      <Composer
        key={conversationKey}
        inputRef={input}
        value={draft}
        onChange={setDraft}
        onSubmit={text => {
          clearDraft()
          goToTail()
          void send(text, quote || undefined)
          if (!active) onSent()
        }}
        onStop={stop}
        streaming={generating}
        disabled={uploading || (streaming && !generating) || !modelReady}
        attachDisabled={uploading || streaming}
        leading={selection ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-full z-20 flex justify-start px-4 pb-2">
            <button
              type="button"
              onMouseDown={event => event.preventDefault()}
              onClick={() => {
                setQuote(selection)
                setSelection('')
                window.getSelection()?.removeAllRanges()
                input.current?.focus({ preventScroll: true })
              }}
              className="pointer-events-auto inline-flex min-h-10 items-center gap-1.5 rounded-full border border-(--separator) bg-surface px-3 text-[14px] font-medium text-brand-ink shadow-lg active:scale-95"
            >
              <Icon name="quote" size={15} />
              引用追问
            </button>
          </div>
        ) : undefined}
        context={active?.book || quote || uploading || !modelReady ? (
          <div className="min-w-0 space-y-1 pb-0.5">
            {!modelReady ? (
              <p role="status" className="px-2 text-[13px] text-quiet">
                {modelStatus.state === 'loading' ? '正在读取模型列表…'
                  : modelStatus.state === 'error' || !models.length ? '模型列表暂不可用'
                    : '先在顶部选择模型，再发送消息。'}
              </p>
            ) : null}
            {uploading ? <p role="status" className="px-2 text-[13px] text-quiet">{importStatus}</p> : null}
            {active?.book ? (
              <button
                type="button"
                onClick={onOpenScope}
                aria-label="阅读范围"
                className="inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-lg bg-field px-2 text-left text-[12.5px] text-secondary active:opacity-60"
              >
                <Icon name="book" size={15} className="shrink-0" />
                <span className="min-w-0 truncate">{active.book.title}</span>
                {active.book.focusChapter != null ? (
                  <span className="shrink-0 text-quiet">第 {active.book.focusChapter + 1} 章</span>
                ) : null}
                <Icon name="down" size={11} className="shrink-0" />
              </button>
            ) : null}
            {quote ? (
              <div className="flex min-w-0 items-center gap-1.5 rounded-lg bg-field pl-2 text-[13px] text-secondary">
                <Icon name="quote" size={15} className="shrink-0" />
                <span className="min-w-0 flex-1 truncate" aria-label="已引用的回答片段">{quote}</span>
                <button
                  type="button"
                  aria-label="移除引用"
                  onClick={() => setQuote('')}
                  className="grid size-9 shrink-0 place-items-center rounded-lg text-quiet active:opacity-50"
                >
                  <Icon name="close" size={15} />
                </button>
              </div>
            ) : null}
          </div>
        ) : undefined}
        onAttach={onUpload}
        enterToSend={!touch && settings.enterToSend}
        placeholder={active?.book && !messages.length ? '向这本书提问…' : active ? '继续追问…' : '问点什么…'}
      />
    </div>
  )
}
