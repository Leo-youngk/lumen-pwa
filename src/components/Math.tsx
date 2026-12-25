import { memo, useEffect, useMemo, useState } from 'react'
import { ensureMath, getLoadedMath, type KatexApi } from '@/lib/math'
import { cn } from '@/lib/cn'

function renderKatex(katex: KatexApi | null, tex: string, display: boolean): string | null {
  if (!katex) return null
  try {
    return katex.renderToString(tex, {
      displayMode: display,
      throwOnError: false,
      strict: false,
      trust: false,
      output: 'htmlAndMathml',
    })
  } catch {
    return null
  }
}

/**
 * Render one formula.
 *
 * Once KaTeX is loaded in memory, formulas render synchronously on first mount
 * so streaming answers never flash raw TeX or shift height between frames.
 */
export const MathBlock = memo(function MathBlock({ tex, display }: { tex: string; display: boolean }) {
  const [katex, setKatex] = useState<KatexApi | null>(() => getLoadedMath())

  useEffect(() => {
    if (katex) return
    let cancelled = false
    void ensureMath().then(mod => {
      if (!cancelled && mod) setKatex(() => mod)
    })
    return () => {
      cancelled = true
    }
  }, [katex])

  const html = useMemo(() => renderKatex(katex, tex, display), [katex, tex, display])
  if (!html) {
    return (
      <code
        className={cn(
          'font-mono text-[0.9em] text-secondary',
          display ? 'my-2 block overflow-x-auto whitespace-pre-wrap' : 'inline',
        )}
      >
        {display ? `$$${tex}$$` : `$${tex}$`}
      </code>
    )
  }

  if (display) {
    return (
      <div
        className="lumen-formula"
        // KaTeX output is sanitised by the library and rendered with
        // `trust: false`, so no user- or model-supplied markup can escape.
        dangerouslySetInnerHTML={{ __html: html }}
      />
    )
  }

  return (
    <span
      className="mx-[0.1em] inline-block align-baseline"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
})
