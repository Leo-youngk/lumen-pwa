import { useEffect, useRef, useState } from 'react'

/** A deterministic local timeline; the model binds one scalar to any drawing,
 * counterfactual, or derived quantity. No clock, network or arbitrary script is exposed. */
export function PhaseControl({ value, onValueChange, label = '演示进度' }: {
  value?: unknown; onValueChange?: (n: number) => void; label?: unknown
}) {
  const pos = Math.max(0, Math.min(1, Number(value) || 0))
  const name = typeof label === 'string' ? label.slice(0, 80) : '演示进度'
  const [playing, setPlaying] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const emit = useRef(onValueChange)
  useEffect(() => { emit.current = onValueChange }, [onValueChange])
  const startAt = useRef(0)
  useEffect(() => {
    if (!playing) return
    const start = performance.now()
    const stop = () => setPlaying(false)
    const visibility = () => { if (document.hidden) stop() }
    const reduce = matchMedia('(prefers-reduced-motion: reduce)')
    const observer = typeof IntersectionObserver === 'undefined' ? undefined :
      new IntersectionObserver(([entry]) => { if (entry && !entry.isIntersecting) stop() })
    if (root.current) observer?.observe(root.current)
    document.addEventListener('visibilitychange', visibility)
    reduce.addEventListener('change', stop)
    const id = window.setInterval(() => {
      const until = Math.min(1, startAt.current + (performance.now() - start) / 6000)
      emit.current?.(Math.round(until * 100) / 100)
      if (until === 1 || document.hidden) stop()
    }, 100)
    return () => { clearInterval(id); observer?.disconnect(); document.removeEventListener('visibilitychange', visibility); reduce.removeEventListener('change', stop) }
  }, [playing])
  return <div ref={root} className="lumen-phase">
    <label>{name}<input type="range" aria-label={name} min="0" max="1" step="0.01" value={pos}
      onChange={e => { setPlaying(false); onValueChange?.(e.currentTarget.valueAsNumber) }} /></label>
    <output aria-hidden="true">{Math.round(pos * 100)}%</output>
    <button type="button" aria-pressed={playing} onClick={() => {
      if (playing) return setPlaying(false)
      startAt.current = pos >= 1 ? 0 : pos
      if (pos >= 1) onValueChange?.(0)
      setPlaying(true)
    }}>{playing ? '暂停' : '播放'}</button>
  </div>
}
export const LUMEN_IUI_COMPONENTS = { PhaseControl }
