/**
 * Context ring.
 *
 * Deliberately tiny: it is on screen in the composer at all times, so it only
 * draws a circle. The breakdown, sliders and compaction live in a lazily loaded
 * sheet.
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

export function ContextLens({ draft, quote }: { draft?: string; quote?: string }) {
  const { active, models } = useLumen()
  const [open, setOpen] = useState(false)
  const model = models.find(item => item.id === active?.model)

  // Only lengths matter here; the ring must not re-render on every streamed
  // character of an unrelated message.
  const percent = useMemo(() => {
    const limit = model?.contextTokens
    if (!limit) return undefined
    const history = (active?.messages ?? []).reduce(
      (total, message) => total + roughTokens(message.content) + roughTokens(message.reasoning ?? ''), 0)
    const planned = 120 + history + (quote ? roughTokens(quote) : 0)
    return Math.min(100, Math.round((planned / limit) * 100))
  }, [active?.messages, model?.contextTokens, quote])

  const radius = 10
  const circumference = 2 * Math.PI * radius
  const offset = percent === undefined ? 0 : circumference - (percent / 100) * circumference
  const warn = percent !== undefined && percent >= 90

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={percent === undefined ? '上下文容量未知' : `上下文已用 ${percent}%`}
        className="grid size-8 place-items-center rounded-full"
      >
        <svg width="24" height="24" viewBox="0 0 24 24" className="-rotate-90" aria-hidden="true">
          <circle cx="12" cy="12" r={radius} fill="none" strokeWidth="2" stroke="currentColor" className="text-(--separator-strong)" />
          {percent !== undefined ? (
            <circle
              cx="12" cy="12" r={radius} fill="none" strokeWidth="2" strokeLinecap="round"
              stroke="currentColor" className={warn ? 'text-danger' : 'text-ink'}
              strokeDasharray={circumference} strokeDashoffset={offset}
            />
          ) : null}
        </svg>
      </button>
      {open ? (
        <Suspense fallback={null}>
          <ContextSheet open onClose={() => setOpen(false)} quote={quote} draft={draft} />
        </Suspense>
      ) : null}
    </>
  )
}
