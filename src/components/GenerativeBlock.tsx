import { memo, useMemo, useState } from 'react'
import type { ValidatedBlockEnvelope } from '@/lib/store'
import { cn } from '@/lib/cn'

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

function calcFormula(formulaId: string, controls: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  if (formulaId === 'compound-monthly-end-v1') {
    const monthly = controls.monthly ?? 0
    const years = controls.years ?? 0
    const annualRatePercent = controls.annualRatePercent ?? controls.rate ?? 0
    const n = years * 12
    const r = annualRatePercent / 1200
    const principal = monthly * n
    const future = r === 0 ? principal : monthly * (Math.expm1(n * Math.log1p(r)) / r)
    out.principal = principal
    out.future = future
    out.gain = future - principal
  } else if (formulaId === 'linear-v1') {
    const a = controls.a ?? 0
    const b = controls.b ?? 0
    const x = controls.x ?? 0
    out.result = a * x + b
  } else if (formulaId === 'energy-balance-v1') {
    const input = controls.input ?? 0
    const loss = controls.loss ?? 0
    out.output = input * (1 - loss / 100)
    out.lossEnergy = input - out.output
  }
  return out
}

export const GenerativeBlock = memo(function GenerativeBlock({ envelope }: { envelope: ValidatedBlockEnvelope }) {
  const props = (envelope.props ?? {}) as Record<string, unknown>
  const title = str(props.title)
  switch (envelope.type) {
    case 'lineChart': {
      const series = arr(props.series) as { id?: string; label?: string; points?: { x: unknown; y: unknown }[] }[]
      const unit = str(props.unit)
      return (
        <figure className="my-3 rounded-[12px] border border-(--separator) bg-surface p-3">
          {title ? <figcaption className="mb-2 text-[13px] font-medium">{title}</figcaption> : null}
          {series.map((s, i) => (
            <div key={i} className="mb-2 last:mb-0">
              <p className="text-[12px] text-quiet">{s.label ?? s.id} {unit ? `(${unit})` : ''}</p>
              <div className="flex flex-wrap gap-1.5">
                {(s.points ?? []).map((p, j) => (
                  <span key={j} className="rounded bg-(--separator) px-2 py-0.5 text-[11px] tabular-nums">{String(p.x)}: {String(p.y)}</span>
                ))}
              </div>
            </div>
          ))}
          <p className="mt-2 text-[11px] text-quiet">{envelope.fallback}</p>
        </figure>
      )
    }
    case 'barChart': {
      const rows = arr(props.rows) as { label?: string; value?: unknown }[]
      const unit = str(props.unit)
      const max = Math.max(1, ...rows.map(r => num(r.value) ?? 0))
      return (
        <figure className="my-3 rounded-[12px] border border-(--separator) bg-surface p-3">
          {title ? <figcaption className="mb-2 text-[13px] font-medium">{title}</figcaption> : null}
          <div className="space-y-1.5">
            {rows.map((r, i) => {
              const v = num(r.value) ?? 0
              return (
                <div key={i} className="flex items-center gap-2 text-[12px]">
                  <span className="w-20 shrink-0 truncate">{r.label}</span>
                  <div className="h-2 flex-1 rounded bg-(--separator)">
                    <div className="h-2 rounded bg-ink" style={{ width: `${Math.max(2, (v / max) * 100)}%` }} />
                  </div>
                  <span className="w-12 text-right tabular-nums">{v}{unit}</span>
                </div>
              )
            })}
          </div>
          <p className="mt-2 text-[11px] text-quiet">{envelope.fallback}</p>
        </figure>
      )
    }
    case 'composition': {
      const segments = arr(props.segments) as { label?: string; value?: unknown }[]
      const total = segments.reduce((s, x) => s + (num(x.value) ?? 0), 0) || 1
      const unit = str(props.unit)
      return (
        <figure className="my-3 rounded-[12px] border border-(--separator) bg-surface p-3">
          {title ? <figcaption className="mb-2 text-[13px] font-medium">{title}</figcaption> : null}
          <div className="flex h-3 overflow-hidden rounded-full bg-(--separator)">
            {segments.map((seg, i) => {
              const v = num(seg.value) ?? 0
              return <div key={i} className="h-3 bg-ink/70" style={{ width: `${(v / total) * 100}%`, opacity: 1 - i * 0.12 }} />
            })}
          </div>
          <ul className="mt-2 space-y-1 text-[12px]">
            {segments.map((seg, i) => (
              <li key={i} className="flex justify-between"><span>{seg.label}</span><span className="tabular-nums">{num(seg.value)}{unit}</span></li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-quiet">{envelope.fallback}</p>
        </figure>
      )
    }
    case 'simulator': {
      const controls = arr(props.controls) as { id: string; label: string; min: number; max: number; step?: number; value: number; unit?: string }[]
      const formulaId = str(props.formulaId)
      const outputs = arr(props.outputs) as { id: string; label: string; unit?: string }[]
      const [state, setState] = useState<Record<string, number>>(() => {
        const init: Record<string, number> = {}
        controls.forEach(c => { init[c.id] = c.value })
        if (envelope.initialState) Object.entries(envelope.initialState).forEach(([k, v]) => { if (typeof v === 'number') init[k] = v })
        return init
      })
      const computed = useMemo(() => calcFormula(formulaId, state), [formulaId, state])
      return (
        <section className="my-3 rounded-[12px] border border-(--separator) bg-surface p-3">
          {title ? <h4 className="mb-2 text-[13px] font-medium">{title}</h4> : null}
          <div className="space-y-3">
            {controls.map(c => (
              <label key={c.id} className="block text-[12px]">
                <span className="flex justify-between"><span>{c.label}</span><span className="tabular-nums">{state[c.id]}{c.unit}</span></span>
                <input
                  type="range"
                  min={c.min}
                  max={c.max}
                  step={c.step ?? 1}
                  value={state[c.id]}
                  onChange={e => setState(s => ({ ...s, [c.id]: Number(e.target.value) }))}
                  className="mt-1 w-full"
                />
              </label>
            ))}
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 text-[12px]">
            {outputs.map(o => (
              <div key={o.id} className="rounded bg-(--separator) p-2">
                <p className="text-quiet">{o.label}</p>
                <p className="font-medium tabular-nums">{computed[o.id]?.toLocaleString?.() ?? '—'}{o.unit}</p>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => {
            const init: Record<string, number> = {}
            controls.forEach(c => { init[c.id] = c.value })
            setState(init)
          }} className="mt-2 text-[11px] text-quiet underline">重置参数</button>
          <p className="mt-2 text-[11px] text-quiet">{envelope.fallback}</p>
        </section>
      )
    }
    case 'relationshipGraph': {
      const nodes = arr(props.nodes) as { id: string; label: string; detail?: string }[]
      const edges = arr(props.edges) as { from: string; to: string; label?: string }[]
      const [selected, setSelected] = useState<string | null>(null)
      const detail = nodes.find(n => n.id === selected)?.detail
      return (
        <section className="my-3 rounded-[12px] border border-(--separator) bg-surface p-3">
          {title ? <h4 className="mb-2 text-[13px] font-medium">{title}</h4> : null}
          <div className="flex flex-wrap gap-2">
            {nodes.map(n => (
              <button key={n.id} type="button" onClick={() => setSelected(n.id)} className={cn('rounded-full px-3 py-1 text-[12px]', selected === n.id ? 'bg-ink text-brand-contrast' : 'bg-(--separator)')}>
                {n.label}
              </button>
            ))}
          </div>
          {detail ? <p className="mt-2 text-[12px] text-secondary">{detail}</p> : null}
          <ul className="mt-2 space-y-1 text-[11px] text-quiet">
            {edges.map((e, i) => <li key={i}>{e.from} → {e.to}{e.label ? ` · ${e.label}` : ''}</li>)}
          </ul>
          <p className="mt-2 text-[11px] text-quiet">{envelope.fallback}</p>
        </section>
      )
    }
    case 'timeline': {
      const items = arr(props.items) as { date?: string; label: string; detail?: string }[]
      return (
        <section className="my-3 rounded-[12px] border border-(--separator) bg-surface p-3">
          {title ? <h4 className="mb-2 text-[13px] font-medium">{title}</h4> : null}
          <ol className="space-y-2 border-l border-(--separator-strong) pl-3 text-[12px]">
            {items.map((it, i) => (
              <li key={i}>
                <p className="font-medium">{it.label}</p>
                {it.date ? <p className="text-[11px] text-quiet">{it.date}</p> : null}
                {it.detail ? <p className="text-quiet">{it.detail}</p> : null}
              </li>
            ))}
          </ol>
          <p className="mt-2 text-[11px] text-quiet">{envelope.fallback}</p>
        </section>
      )
    }
    case 'comparisonTable': {
      const columns = arr(props.columns) as { id: string; label: string }[]
      const rows = arr(props.rows) as { id: string; cells?: Record<string, unknown> }[]
      return (
        <section className="my-3 rounded-[12px] border border-(--separator) bg-surface p-3">
          {title ? <h4 className="mb-2 text-[13px] font-medium">{title}</h4> : null}
          <div className="overflow-x-auto">
            <table className="min-w-full text-[12px]">
              <thead><tr>{columns.map(c => <th key={c.id} className="px-2 py-1 text-left">{c.label}</th>)}</tr></thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.id} className="border-t border-(--separator)">
                    {columns.map(c => <td key={c.id} className="px-2 py-1">{String(r.cells?.[c.id] ?? '')}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[11px] text-quiet">{envelope.fallback}</p>
        </section>
      )
    }
    case 'quiz': {
      const questions = arr(props.questions) as { id: string; prompt: string; choices: { id: string; label: string }[]; answerId?: string; explanation?: string }[]
      const [answers, setAnswers] = useState<Record<string, string>>({})
      const [submitted, setSubmitted] = useState(false)
      return (
        <section className="my-3 rounded-[12px] border border-(--separator) bg-surface p-3">
          {title ? <h4 className="mb-2 text-[13px] font-medium">{title}</h4> : null}
          {questions.map(q => (
            <div key={q.id} className="mb-3">
              <p className="text-[12px] font-medium">{q.prompt}</p>
              <div className="mt-1 space-y-1">
                {q.choices.map(c => (
                  <label key={c.id} className="flex items-center gap-2 text-[12px]">
                    <input type="radio" name={q.id} checked={answers[q.id] === c.id} onChange={() => setAnswers(a => ({ ...a, [q.id]: c.id }))} />
                    {c.label}
                  </label>
                ))}
              </div>
              {submitted && q.explanation ? <p className="mt-1 text-[11px] text-quiet">{q.explanation}</p> : null}
            </div>
          ))}
          <button type="button" onClick={() => setSubmitted(true)} className="rounded bg-ink px-3 py-1 text-[12px] text-brand-contrast">提交</button>
          <p className="mt-2 text-[11px] text-quiet">{envelope.fallback}</p>
        </section>
      )
    }
    case 'choice': {
      const options = arr(props.options) as { id: string; label: string; description?: string }[]
      const multiple = Boolean(props.multiple)
      const [selected, setSelected] = useState<string[]>([])
      function toggle(id: string) {
        setSelected(prev => multiple ? (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]) : [id])
      }
      return (
        <section className="my-3 rounded-[12px] border border-(--separator) bg-surface p-3">
          {title ? <h4 className="mb-2 text-[13px] font-medium">{title}</h4> : null}
          <div className="space-y-1">
            {options.map(o => (
              <button key={o.id} type="button" onClick={() => toggle(o.id)} className={cn('block w-full rounded px-3 py-2 text-left text-[12px]', selected.includes(o.id) ? 'bg-ink text-brand-contrast' : 'bg-(--separator)')}>
                <span className="font-medium">{o.label}</span>
                {o.description ? <span className="ml-2 text-[11px] opacity-80">{o.description}</span> : null}
              </button>
            ))}
          </div>
          <p className="mt-2 text-[11px] text-quiet">已选：{selected.join(', ') || '无'}（需用户确认后发送）</p>
          <p className="mt-1 text-[11px] text-quiet">{envelope.fallback}</p>
        </section>
      )
    }
    case 'flowchart': {
      const nodes = arr(props.nodes) as { id: string; label: string }[]
      const edges = arr(props.edges) as { from: string; to: string; label?: string }[]
      return (
        <section className="my-3 rounded-[12px] border border-(--separator) bg-surface p-3">
          {title ? <h4 className="mb-2 text-[13px] font-medium">{title}</h4> : null}
          <div className="flex flex-wrap gap-2">
            {nodes.map(n => <span key={n.id} className="rounded bg-(--separator) px-3 py-1 text-[12px]">{n.label}</span>)}
          </div>
          <ul className="mt-2 space-y-1 text-[11px] text-quiet">
            {edges.map((e, i) => <li key={i}>{e.from} → {e.to}{e.label ? ` · ${e.label}` : ''}</li>)}
          </ul>
          <p className="mt-2 text-[11px] text-quiet">{envelope.fallback}</p>
        </section>
      )
    }
    case 'checklist': {
      const items = arr(props.items) as { id: string; label: string; detail?: string }[]
      const [done, setDone] = useState<Record<string, boolean>>({})
      return (
        <section className="my-3 rounded-[12px] border border-(--separator) bg-surface p-3">
          {title ? <h4 className="mb-2 text-[13px] font-medium">{title}</h4> : null}
          <ul className="space-y-1 text-[12px]">
            {items.map(it => (
              <li key={it.id}>
                <label className="flex items-start gap-2">
                  <input type="checkbox" checked={Boolean(done[it.id])} onChange={e => setDone(d => ({ ...d, [it.id]: e.target.checked }))} />
                  <span>
                    {it.label}
                    {it.detail ? <span className="ml-1 text-[11px] text-quiet">{it.detail}</span> : null}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-quiet">{envelope.fallback}</p>
        </section>
      )
    }
    case 'flashcards': {
      const cards = arr(props.cards) as { id: string; front: string; back: string }[]
      const [index, setIndex] = useState(0)
      const [flipped, setFlipped] = useState(false)
      const card = cards[index]
      return (
        <section className="my-3 rounded-[12px] border border-(--separator) bg-surface p-3">
          {title ? <h4 className="mb-2 text-[13px] font-medium">{title}</h4> : null}
          {card ? (
            <button type="button" onClick={() => setFlipped(f => !f)} className="block w-full rounded bg-(--separator) p-4 text-center text-[13px]">
              {flipped ? card.back : card.front}
            </button>
          ) : null}
          <div className="mt-2 flex gap-2 text-[12px]">
            <button type="button" onClick={() => { setIndex(i => Math.max(0, i - 1)); setFlipped(false) }} className="rounded bg-(--separator) px-2 py-1">上一张</button>
            <button type="button" onClick={() => { setIndex(i => Math.min(cards.length - 1, i + 1)); setFlipped(false) }} className="rounded bg-(--separator) px-2 py-1">下一张</button>
            <span className="text-quiet">{index + 1}/{cards.length}</span>
          </div>
          <p className="mt-2 text-[11px] text-quiet">{envelope.fallback}</p>
        </section>
      )
    }
    default:
      return (
        <div className="my-3 rounded-[12px] border border-(--separator) bg-surface p-3 text-[12px] text-quiet">
          {envelope.fallback}
        </div>
      )
  }
})