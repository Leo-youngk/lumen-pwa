import { Suspense, lazy, memo, useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { ResearchSource, ResearchStep, SourceAccessStatus } from '@/lib/api'
import type { Message, ThemeName } from '@/lib/store'
import {
  readStreamReasoning,
  readStreamResearchSteps,
  readStreamSources,
  readStreamText,
  subscribeStream,
} from '@/state/streamStore'
import { cn } from '@/lib/cn'
import { pendingCue } from '@/lib/memoryCue'
import { isSafeExternalUrl } from '@/lib/iuiStorage'
import { Icon } from './Icon'
import { TypingIndicator } from './TypingIndicator'

/** Outline only appears under a long, finished answer. */
const MemoryCueInvite = lazy(() => import('./MemoryCueInvite').then(m => ({ default: m.MemoryCueInvite })))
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

function useStreamingResearchSteps(id: string, streaming: boolean): ResearchStep[] | null {
  const subscribe = useCallback(
    (listener: () => void) => (streaming ? subscribeStream(id, listener) : () => {}),
    [id, streaming],
  )
  const snapshot = useCallback(
    () => (streaming ? readStreamResearchSteps(id) : null),
    [id, streaming],
  )
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

function useStreamingSources(id: string, streaming: boolean): ResearchSource[] | null {
  const subscribe = useCallback(
    (listener: () => void) => (streaming ? subscribeStream(id, listener) : () => {}),
    [id, streaming],
  )
  const snapshot = useCallback(
    () => (streaming ? readStreamSources(id) : null),
    [id, streaming],
  )
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

const SOURCE_STATUS_LABELS: Record<SourceAccessStatus, string> = {
  fetched_full: '已读全文',
  fetched_partial: '已读节选',
  abstract_only: '论文摘要',
  metadata_only: '书目信息',
  searched: '搜索摘要',
  paywalled: '付费/登录受限',
  blocked: '站点限制访问',
  unavailable: '无法访问',
}

function ResearchDisclosure({
  steps,
  streaming,
  sourcesCount,
}: {
  steps: ResearchStep[]
  streaming: boolean
  sourcesCount: number
}) {
  if (!steps.length) return null
  const activeStep = streaming ? [...steps].reverse().find(s => s.phase === 'start') : undefined
  const doneCount = steps.filter(s => s.phase === 'done').length
  const summaryText = activeStep
    ? activeStep.label
    : sourcesCount > 0
      ? `已完成 ${doneCount || steps.length} 次检索 · 参考 ${sourcesCount} 篇来源`
      : `已完成 ${doneCount || steps.length} 次联网检索`

  return (
    <details className="lumen-disclosure mb-2">
      <summary className="lumen-disclosure__summary">
        {activeStep ? (
          <span aria-hidden="true" className="size-1.5 shrink-0 animate-pulse rounded-full bg-ink/70" />
        ) : (
          <Icon name="search" size={12} strokeWidth={2} className="shrink-0 text-quiet" />
        )}
        <span className="min-w-0 truncate">{summaryText}</span>
      </summary>
      <ul className="lumen-disclosure__body space-y-1">
        {steps.map((step, index) => (
          <li key={`${step.round}-${step.tool}-${index}`} className="flex items-start gap-1.5 text-[12.5px] leading-snug text-quiet">
            <span aria-hidden="true" className="mt-1.5 size-1 shrink-0 rounded-full bg-(--separator-strong)" />
            <span className="min-w-0 break-words">
              {step.label}
            </span>
          </li>
        ))}
      </ul>
    </details>
  )
}

function SourcesDisclosure({ sources }: { sources: ResearchSource[] }) {
  const valid = sources.filter(s => s?.url && isSafeExternalUrl(s.url))
  if (!valid.length) return null
  const readCount = valid.filter(s => s.status === 'fetched_full' || s.status === 'fetched_partial').length
  const label = readCount > 0
    ? `来源 · ${valid.length}（已读正文 ${readCount}）`
    : `来源 · ${valid.length}`

  return (
    <details className="lumen-disclosure lumen-sources mt-2">
      <summary className="lumen-disclosure__summary">
        <span className="min-w-0 truncate">{label}</span>
      </summary>
      <ol className="lumen-disclosure__body space-y-2">
        {valid.map(source => {
          const statusLabel = SOURCE_STATUS_LABELS[source.status] ?? '参考来源'
          const unreadOrLimited = source.status === 'blocked' || source.status === 'paywalled' || source.status === 'unavailable'
          return (
            <li key={`${source.id}-${source.url}`} className="flex items-start gap-2 text-[13px] leading-snug">
              <span className="mt-0.5 shrink-0 font-mono text-[11.5px] text-quiet tabular-nums">[{source.id}]</span>
              <div className="min-w-0 flex-1">
                <a
                  href={source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-ink underline decoration-(--separator-strong) underline-offset-2 active:opacity-60"
                >
                  {source.title || source.domain}
                </a>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-quiet">
                  <span>{source.domain}</span>
                  {source.publishedAt ? <span>{source.publishedAt}</span> : null}
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.25 text-[11px]',
                      unreadOrLimited ? 'bg-accent-orange text-accent-orange-ink' : 'bg-field text-secondary',
                    )}
                  >
                    {statusLabel}
                  </span>
                </div>
              </div>
            </li>
          )
        })}
      </ol>
    </details>
  )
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
    <div data-message-id={message.id} className="lumen-message-item flex justify-end px-4 py-2">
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
  // Streaming text/research/sources live outside state; only this message subscribes.
  const live = useStreamingText(message.id, streaming)
  const content = live ?? message.content
  const liveReasoning = useReasoningText(message.id, streaming && showReasoning)
  const reasoningText = liveReasoning ?? message.reasoning ?? ''
  const hasReasoning = Boolean(reasoningText.trim())
  const liveSteps = useStreamingResearchSteps(message.id, streaming)
  const researchSteps = liveSteps ?? message.researchSteps ?? []
  const liveSources = useStreamingSources(message.id, streaming)
  const sources = liveSources ?? message.sources ?? []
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
    <div className={cn('px-4 py-3', !streaming && 'lumen-message-item')}>
      {researchSteps.length > 0 ? (
        <ResearchDisclosure steps={researchSteps} streaming={streaming} sourcesCount={sources.length} />
      ) : null}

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
              <Suspense fallback={<div className="whitespace-pre-wrap">{message.reasoning}</div>}>
                <Markdown source={reasoningText} streaming={streaming} paragraphSpacing={8} />
              </Suspense>
            </div>
          ) : null}
        </div>
      ) : null}

      {empty && streaming ? (
        researchSteps.length === 0 ? <TypingIndicator /> : null
      ) : (
        <div data-assistant-answer="" data-message-id={message.id} className="select-text text-ink" style={{ fontSize: `${fontSize}px`, lineHeight }}>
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
        </div>
      )}

      {!streaming && sources.length > 0 ? (
        <SourcesDisclosure sources={sources} />
      ) : null}

      {message.incomplete && !streaming ? (
        <p className="mt-1.5 text-[12px] text-quiet">
          {message.truncated ? '已达模型单次输出上限，已保留已生成正文' : '回答未完成'}
        </p>
      ) : null}

      {!empty && !streaming ? (
        <div className="mt-1 flex flex-wrap items-center gap-0.5">
          <MessageAction
            icon={copyStatus === 'done' ? 'check' : 'copy'}
            label={copyStatus === 'done' ? '已复制回答' : '复制回答'}
            onClick={() => void copyAnswer()}
          />
          {onRetry ? <MessageAction icon="refresh" label="重新生成" onClick={onRetry} /> : null}
          {onContinue ? (
            <button type="button" onClick={onContinue} className="min-h-9 rounded-full px-2 text-[13px] text-brand-ink active:opacity-60">
              {message.truncated ? '继续写完' : '继续生成'}
            </button>
          ) : null}
          {onBranch ? (
            <button type="button" onClick={onBranch} className="min-h-9 rounded-full px-2 text-[13px] text-brand-ink active:opacity-60">
              分支
            </button>
          ) : null}
          <Suspense fallback={null}>
            <AnswerOutline source={content} messageId={message.id} />
          </Suspense>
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

      {!streaming && pendingCue(message.id) && <Suspense fallback={null}><MemoryCueInvite messageId={message.id} /></Suspense>}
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
