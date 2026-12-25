import { Suspense, lazy, memo, useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { Message, ThemeName } from '@/lib/store'
import { readStreamReasoning, readStreamText, subscribeStream } from '@/state/streamStore'
import { cn } from '@/lib/cn'
import { pendingCue } from '@/lib/memoryCue'
import { Icon } from './Icon'
import { TypingIndicator } from './TypingIndicator'

/** Outline only appears under a long, finished answer. */
const MemoryCueInvite = lazy(() => import('./MemoryCueInvite').then(m=>({default:m.MemoryCueInvite})))
const AnswerOutline = lazy(() =>
  import('./AnswerOutline').then(module => ({ default: module.AnswerOutline })),
)

/**
 * The Markdown pipeline and the UI renderers load the first time an
 * answer is rendered. A cold start has no answers, so none of it belongs in the
 * shell bundle.
 */
const Markdown = lazy(() =>
  import('./Markdown').then(module => ({ default: module.Markdown })),
)

/**
 * Live text for a message that is currently streaming.
 *
 * Only the streaming message subscribes, so a chunk does not re-render the list.
 * Outside a stream this returns null and the committed text is used instead.
 */
function useStreamingText(id: string, streaming: boolean): string | null {
  const subscribe = useCallback(
    (listener: () => void) => (streaming ? subscribeStream(id, listener) : () => {}),
    [id, streaming],
  )
  const snapshot = useCallback(
    () => (streaming ? readStreamText(id) : null),
    [id, streaming],
  )
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/** Subscribe to reasoning separately so body-only updates do not rerender it. */
export function useReasoningText(id: string, streaming: boolean): string | null {
  const subscribe = useCallback(
    (listener: () => void) => (streaming ? subscribeStream(id, listener) : () => {}),
    [id, streaming],
  )
  const snapshot = useCallback(
    () => (streaming ? readStreamReasoning(id) : null),
    [id, streaming],
  )
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/**
 * Load-in placeholder.
 *
 * It must not echo the raw source: showing the unparsed text for even one frame
 * is exactly what makes `**bold**` flash on screen.
 */
function AnswerSkeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="space-y-2 py-0.5" aria-hidden="true">
      {Array.from({ length: lines }, (_, index) => (
        <div
          key={index}
          className="h-[0.85em] animate-pulse rounded bg-(--separator)"
          style={{ width: index === lines - 1 ? '62%' : '100%', animationDelay: `${index * 90}ms` }}
        />
      ))}
    </div>
  )
}

export const UserBubble = memo(function UserBubble({ message }: { message: Message }) {
  return (
    <div data-message-id={message.id} className="flex justify-end px-4 py-2">
      <div
        className={cn(
          'max-w-[88%] rounded-[18px] bg-bubble px-4 py-2.5',
          'text-[15.5px] leading-[1.55] whitespace-pre-wrap break-words',
        )}
      >
        {message.quote ? (
          <blockquote aria-label="引用的回答" title={message.quote} className="mb-1 line-clamp-3 border-l-2 border-(--separator-strong) pl-2 text-[13px] whitespace-pre-line text-quiet">
            {message.quote}
          </blockquote>
        ) : null}
        {message.content}
      </div>
    </div>
  )
})

export const AssistantBubble = memo(function AssistantBubble({
  message,
  streaming,
  compact,
  fontSize,
  lineHeight,
  paragraphSpacing,
  conversationId,
  theme,
  canSend,
  onSend,
  onRetry,
  onContinue,
  onBranch,
}: {
  message: Message
  streaming: boolean
  compact: boolean
  fontSize: number
  lineHeight: number
  paragraphSpacing?: number
  conversationId?: string
  theme?: ThemeName
  canSend?: boolean
  onSend?: (text: string) => void
  onRetry?: () => void
  onContinue?: () => void
  onBranch?: () => void
}) {
  const [showReasoning, setShowReasoning] = useState(false)
  const [copyStatus, setCopyStatus] = useState<'idle' | 'done' | 'error'>('idle')
  const [speaking, setSpeaking] = useState(false)
  // Streaming text lives outside state; only this message subscribes to it.
  const live = useStreamingText(message.id, streaming)
  const content = live ?? message.content
  const liveReasoning = useReasoningText(message.id, streaming && showReasoning)
  const reasoningText = liveReasoning ?? message.reasoning ?? ''
  const hasReasoning = Boolean(reasoningText.trim())
  const empty = !content.trim()

  useEffect(() => {
    if (copyStatus !== 'done') return
    const timer = window.setTimeout(() => setCopyStatus('idle'), 1500)
    return () => window.clearTimeout(timer)
  }, [copyStatus])

  // Stop the voice if the message unmounts (navigating away mid-read).
  useEffect(() => () => {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel()
  }, [])

  async function copyAnswer() {
    try {
      // Copy readable text: a UI block becomes its fallback, never raw JSON.
      const { plainAnswerText } = await import('@/lib/generative')
      await navigator.clipboard.writeText(plainAnswerText(content))
      setCopyStatus('done')
    } catch {
      setCopyStatus('error')
    }
  }

  async function speak() {
    if (!('speechSynthesis' in window)) return
    if (speaking) {
      window.speechSynthesis.cancel()
      setSpeaking(false)
      return
    }
    const { plainAnswerText } = await import('@/lib/generative')
    const text = plainText(plainAnswerText(content))
    if (!text) return
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = 'zh-CN'
    utterance.onend = () => setSpeaking(false)
    utterance.onerror = () => setSpeaking(false)
    window.speechSynthesis.cancel()
    window.speechSynthesis.speak(utterance)
    setSpeaking(true)
  }

  return (
    <div className="px-4 py-3">
      {hasReasoning ? (
        <div className="mb-1.5">
          <button
            type="button"
            onClick={() => setShowReasoning(value => !value)}
            className="inline-flex items-center gap-1 text-[13px] text-quiet transition-opacity active:opacity-50"
          >
            <Icon name={showReasoning ? 'down' : 'right'} size={11} strokeWidth={2.2} />
            {showReasoning ? '收起思考' : '思考过程'}
          </button>
          {showReasoning ? (
            <div className="mt-1 border-l border-(--separator-strong) pl-2.5 text-[13px] leading-[1.7] text-quiet">
              {/* Reasoning is model output too; rendering it as Markdown keeps
                  `**emphasis**` from showing up as literal asterisks. */}
              <Suspense fallback={<div className="whitespace-pre-wrap">{message.reasoning}</div>}>
                <Markdown source={reasoningText} streaming={streaming} paragraphSpacing={8} />
              </Suspense>
            </div>
          ) : null}
        </div>
      ) : null}

      {empty && streaming ? (
        <TypingIndicator />
      ) : (
        <div data-assistant-answer="" data-message-id={message.id} className="select-text text-ink" style={{ fontSize: `${fontSize}px`, lineHeight }}>
          {!streaming ? (
            <Suspense fallback={null}>
              <AnswerOutline source={content} messageId={message.id} />
            </Suspense>
          ) : null}
          <Suspense fallback={<AnswerSkeleton />}>
            <Markdown
              source={content}
              streaming={streaming}
              paragraphSpacing={paragraphSpacing}
              conversationId={conversationId}
              messageId={message.id}
              theme={theme}
              canSend={canSend}
              onSend={onSend}
            />
          </Suspense>
          {streaming ? (
            <span
              aria-hidden="true"
              className="ml-0.5 inline-block h-[1.05em] w-[2px] translate-y-[0.16em] animate-pulse bg-ink/70 align-baseline"
            />
          ) : null}
        </div>
      )}
      {message.incomplete && !streaming ? <p className="mt-1 text-[12px] text-quiet">回答未完成</p> : null}

      {!empty && !streaming ? (
        <div className="mt-1 flex items-center gap-0.5">
          <MessageAction
            icon={copyStatus === 'done' ? 'check' : 'copy'}
            label={copyStatus === 'done' ? '已复制回答' : '复制回答'}
            onClick={() => void copyAnswer()}
          />
          {onRetry ? <MessageAction icon="refresh" label="重新生成" onClick={onRetry} /> : null}
          {onContinue ? (
            <button type="button" onClick={onContinue} className="min-h-9 rounded-full px-2 text-[13px] text-brand-ink active:opacity-60">
              继续生成
            </button>
          ) : null}
          {onBranch ? (
            <button type="button" onClick={onBranch} className="min-h-9 rounded-full px-2 text-[13px] text-brand-ink active:opacity-60">
              分支
            </button>
          ) : null}
          <MessageAction
            icon={speaking ? 'stop' : 'speaker'}
            label={speaking ? '停止朗读' : '朗读回答'}
            onClick={speak}
          />
          <span role="status" className={copyStatus === 'error' ? 'text-[12px] text-quiet' : 'sr-only'}>
            {copyStatus === 'error' ? '复制失败，请选中文字后复制。' : copyStatus === 'done' ? '已复制回答' : ''}
          </span>
        </div>
      ) : null}

      {!streaming && pendingCue(message.id) && <Suspense fallback={null}><MemoryCueInvite messageId={message.id}/></Suspense>}
      {compact ? null : <div className="h-2" />}
    </div>
  )
})

/** Icon-only action under an answer, matching the assistant-app convention. */
function MessageAction({
  icon,
  label,
  onClick,
}: {
  icon: 'copy' | 'check' | 'refresh' | 'speaker' | 'stop'
  label: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="-ml-1.5 grid size-9 place-items-center rounded-full text-quiet transition-colors duration-150 hover:text-ink active:bg-(--separator)"
    >
      <Icon name={icon} size={16} strokeWidth={1.9} />
    </button>
  )
}

/** Strip Markdown syntax before handing text to the speech synthesiser. */
function plainText(markdown: string) {
  return markdown
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, '$1')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
