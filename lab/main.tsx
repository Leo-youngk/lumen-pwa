/**
 * Component lab.
 *
 * Development only. `npm run ui:lab` serves this page and production builds
 * never include it (the entry list is only added when LAB=1).
 *
 * Every fixture here is synthetic and clearly marked. Nothing in this page
 * calls a model, reads a real conversation, or reaches the network.
 */
import { StrictMode, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/styles/app.css'
import { GenerativeBlock } from '@/components/GenerativeBlock'
import { GENERATIVE_COMPONENTS } from '@/lib/generative'
import type { ThemeName } from '@/lib/store'
import { generateFixtures } from './fixtures'
import { IuiLab } from './iui'
import { cn } from '@/lib/cn'

const THEMES: { id: ThemeName; label: string }[] = [
  { id: 'light', label: '浅色' },
  { id: 'dark', label: '深色' },
  { id: 'mono', label: '单色' },
  { id: 'cream', label: '米色' },
]

const WIDTHS = [320, 360, 393, 440, 768] as const

function Lab() {
  const [mode, setMode] = useState<'iui' | 'legacy'>('iui')
  const [theme, setTheme] = useState<ThemeName>('light')
  const [width, setWidth] = useState<number>(360)
  const [only, setOnly] = useState<string>('all')
  const fixtures = generateFixtures()
  const visible = only === 'all' ? fixtures : fixtures.filter(item => item.type === only)

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  return (
    <div data-theme={theme} className="h-dvh overflow-y-auto bg-canvas p-4 text-ink">
      <header className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="text-[17px] font-semibold">组件实验室</h1>
        <span className="text-[12px] text-quiet">全部为合成数据，不连接任何服务</span>
        <div className="ml-auto flex gap-1.5">
          <button
            type="button"
            aria-pressed={mode === 'iui'}
            onClick={() => setMode('iui')}
            className={cn('rounded-full px-3 py-1.5 text-[12.5px]',
              mode === 'iui' ? 'bg-ink text-brand-contrast' : 'bg-field text-secondary')}
          >
            流式 IUI 演练
          </button>
          <button
            type="button"
            aria-pressed={mode === 'legacy'}
            onClick={() => setMode('legacy')}
            className={cn('rounded-full px-3 py-1.5 text-[12.5px]',
              mode === 'legacy' ? 'bg-ink text-brand-contrast' : 'bg-field text-secondary')}
          >
            旧版 12 组件
          </button>
        </div>
      </header>

      <div className="mb-5 flex flex-wrap gap-2">
        {THEMES.map(item => (
          <button
            key={item.id}
            type="button"
            aria-pressed={theme === item.id}
            onClick={() => setTheme(item.id)}
            className={cn('rounded-full px-3 py-1.5 text-[13px]',
              theme === item.id ? 'bg-ink text-brand-contrast' : 'bg-field text-secondary')}
          >
            {item.label}
          </button>
        ))}
      </div>

      {mode === 'iui' ? (
        <IuiLab embedded />
      ) : (
        <>
          <div className="mb-5 flex flex-wrap gap-2">
            {WIDTHS.map(value => (
              <button
                key={value}
                type="button"
                aria-pressed={width === value}
                onClick={() => setWidth(value)}
                className={cn('rounded-full px-3 py-1.5 text-[13px]',
                  width === value ? 'bg-ink text-brand-contrast' : 'bg-field text-secondary')}
              >
                {value}px
              </button>
            ))}
          </div>

          <div className="mb-5 flex flex-wrap gap-2">
            <button
              type="button"
              aria-pressed={only === 'all'}
              onClick={() => setOnly('all')}
              className={cn('rounded-full px-3 py-1.5 text-[12.5px]',
                only === 'all' ? 'bg-ink text-brand-contrast' : 'bg-field text-secondary')}
            >
              全部
            </button>
            {GENERATIVE_COMPONENTS.map(type => (
              <button
                key={type}
                type="button"
                aria-pressed={only === type}
                onClick={() => setOnly(type)}
                className={cn('rounded-full px-3 py-1.5 text-[12.5px]',
                  only === type ? 'bg-ink text-brand-contrast' : 'bg-field text-secondary')}
              >
                {type}
              </button>
            ))}
          </div>

          <div className="grid gap-6" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${width}px, 1fr))` }}>
            {visible.map((fixture, index) => (
              <section key={`${fixture.type}-${index}`} style={{ maxWidth: width }} className="rounded-[14px] border border-(--separator) p-3">
                <h2 className="mb-2 text-[13px] font-medium">
                  {fixture.type}
                  <span className="ml-2 text-[11.5px] font-normal text-quiet">{fixture.note}</span>
                </h2>
                {fixture.envelope ? (
                  <GenerativeBlock envelope={fixture.envelope} />
                ) : (
                  <p className="rounded-[10px] bg-field p-3 text-[12.5px] text-quiet">{fixture.fallbackOnly}</p>
                )}
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

createRoot(document.getElementById('lab')!).render(
  <StrictMode>
    <Lab />
  </StrictMode>,
)
