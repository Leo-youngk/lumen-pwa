/**
 * Context capacity in the header.
 *
 * A ring plus the percentage, and nothing else: the breakdown, the sliders and
 * manual compaction live in a lazily loaded sheet so the shell stays small.
 *
 * The ring is the only place context is shown. When a model's limit is unknown
 * there is no percentage to print, so the track becomes dashed and the number
 * is omitted — an unknown limit is never drawn as 0%.
 */
import { Suspense, lazy, useMemo, useState } from 'react'
import { useLumen } from '@/state/LumenContext'

const ContextSheet = lazy(() =>
  import('@/components/ContextSheet').then(module => ({ default: module.ContextSheet })),
)

/** Same 4-characters-per-token estimate the planner uses. */
function roughTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

/** 1M → "1M", 128000 → "128K", 16384 → "16K". */
function formatLimit(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`
  }
  return `${Math.round(tokens / 1000)}K`
}

export function ContextLens({ draft, quote }: { draft?: string; quote?: string }) {
  const { active, models, model } = useLumen()
  const [open, setOpen] = useState(false)
  // Before a conversation exists the header shows the default model, so the
  // ring has to follow the same model rather than going blank.
  const modelId = active?.model || model
  const selected = models.find(item => item.id === modelId)
  const limit = selected?.contextTokens

  // Only lengths matter here; the ring must not re-render on every streamed
  // character of an unrelated message.
  const percent = useMemo(() => {
    if (!limit) return undefined
    const history = (active?.messages ?? []).reduce(
      (total, message) => total + roughTokens(message.content) + roughTokens(message.reasoning ?? ''), 0)
    const planned = 120 + history + (quote ? roughTokens(quote) : 0)
    return Math.min(100, Math.round((planned / limit) * 100))
  }, [active?.messages, limit, quote])

  const radius = 10
  const circumference = 2 * Math.PI * radius
  const offset = percent === undefined ? 0 : circumference - (percent / 100) * circumference
  const warn = percent !== undefined && percent >= 90
  const label = percent === undefined
    ? '上下文容量未知，点击查看估算'
    : `上下文已用 ${percent}%，容量 ${formatLimit(limit!)}`

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={label}
        title={label}
        className="inline-flex h-11 shrink-0 items-center gap-[3px] rounded-full pr-1.5 pl-1 transition-[transform,background-color] duration-150 ease-(--ease-tap) active:scale-95 active:bg-field"
      >
        <svg width="20" height="20" viewBox="0 0 24 24" className="-rotate-90" aria-hidden="true">
          <circle
            cx="12" cy="12" r={radius} fill="none" strokeWidth="2" stroke="currentColor"
            className="text-(--separator-strong)"
            // A dashed track marks "limit unknown" without pretending it is 0%.
            {...percent === undefined ? { strokeDasharray: '2.5 3' } : {}}
          />
          {percent !== undefined ? (
            <circle
              cx="12" cy="12" r={radius} fill="none" strokeWidth="2" strokeLinecap="round"
              stroke="currentColor" className={warn ? 'text-danger' : 'text-ink'}
              strokeDasharray={circumference} strokeDashoffset={offset}
            />
          ) : null}
        </svg>
        {/* At 0% the arc has no length, so the number is what makes the state readable. */}
        <span
          aria-hidden="true"
          className={`min-w-[1.6em] text-left text-[11px] leading-none tabular-nums ${warn ? 'text-danger' : 'text-quiet'}`}
        >
          {percent === undefined ? '—' : `${percent}%`}
        </span>
      </button>
      {open ? (
        <Suspense fallback={null}>
          <ContextSheet open onClose={() => setOpen(false)} quote={quote} draft={draft} />
        </Suspense>
      ) : null}
    </>
  )
}
