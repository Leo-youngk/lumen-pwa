/**
 * Streaming Intelligent UI Lab.
 *
 * Covers all 5 acceptance scenarios without calling a real model or network:
 *   1. Token-by-token streaming of an unclosed ```iui fence
 *   2. Slider + <derive> + <Chart> + reload persistence
 *   3. Mixed CJK prose + KaTeX + ```iui + Shiki code + GFM table
 *   4. send() callback loop + streaming guard + copy / safe-url blocking
 *   5. Broken ```iui graceful fallback + manual repair + legacy ```lumen-ui compatibility
 */
import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/styles/app.css'
import { Markdown } from '@/components/Markdown'
import { cn } from '@/lib/cn'
import type { ThemeName } from '@/lib/store'
import { IUI_PROMPT_EXAMPLES } from '../worker/iui-prompt.mjs'

const THEMES: { id: ThemeName; label: string }[] = [
  { id: 'light', label: '浅色' },
  { id: 'dark', label: '深色' },
  { id: 'mono', label: '单色' },
  { id: 'cream', label: '米色' },
]

const WIDTHS = [360, 393, 440, 768] as const

const CASE1_SOURCE = [
  '下面是**复利增长演示**，围栏尚未闭合时就会开始边流边画：',
  '',
  '```iui',
  IUI_PROMPT_EXAMPLES.simulator,
  '```',
  '',
  '调整上方滑块可实时观察本金与收益变化（示例假设）。',
].join('\n')

const CASE2_KEY = 'iui:lab-iui:case-2:0'
const CASE2_SOURCE = [
  '拖动滑块改变定投参数，刷新页面或点击「模拟刷新」后状态仍会保留：',
  '',
  '```iui',
  IUI_PROMPT_EXAMPLES.simulator,
  '```',
].join('\n')

const CASE3_SOURCE = [
  '当利率为 $r = 0$ 时，终值**严格等于本金**；若单价从 $100 降到 $85，需关注边际毛利。复利公式如下：',
  '',
  '$$',
  'F = P \\cdot \\frac{(1 + r)^n - 1}{r}',
  '$$',
  '',
  '```iui',
  IUI_PROMPT_EXAMPLES.tabs,
  '```',
  '',
  '对应的 TypeScript 计算函数（Shiki 高亮）：',
  '',
  '```typescript',
  'export function compoundFuture(monthly: number, years: number, annualRate: number): number {',
  '  const n = years * 12',
  '  const r = annualRate / 1200',
  '  return r === 0 ? monthly * n : monthly * (Math.expm1(n * Math.log1p(r)) / r)',
  '}',
  '```',
  '',
  '| 方案 | 目标年化（示例） | 波动特征 |',
  '| --- | ---: | --- |',
  '| 稳健 | 4% | 低回撤 |',
  '| 均衡 | 7% | 中等波动 |',
  '| 进取 | 10% | 高波动 |',
].join('\n')

const CASE4_SOURCE = [
  '选择方案并触发回调、剪贴板复制或链接安全校验：',
  '',
  '```iui',
  `<state plan="balanced" persist />
<card>
  <Tabs bind:value={plan}>
    <TabsList aria-label="下一步动作">
      <TabsTab value="balanced">均衡方案</TabsTab>
      <TabsTab value="growth">进取方案</TabsTab>
    </TabsList>
    <TabsPanel value="balanced">
      <row gap={2}><title level={4}>均衡方案</title><badge color="info" variant="soft">推荐</badge></row>
    </TabsPanel>
    <TabsPanel value="growth">
      <row gap={2}><title level={4}>进取方案</title><badge color="warning" variant="soft">高波动</badge></row>
    </TabsPanel>
  </Tabs>
  <row gap={2} wrap>
    <Button variant="solid" on:click={send("按选定方案生成执行清单", { plan })}>发送追问</Button>
    <Button on:click={copy("已选择方案：" + plan)}>复制参数</Button>
    <Button variant="ghost" on:click={open("https://example.com")}>安全外链</Button>
    <Button variant="ghost" on:click={open("javascript:alert(1)")}>拦截危险链接</Button>
  </row>
</card>`,
  '```',
].join('\n')

const CASE5_BROKEN_IUI = [
  '下面故意包含合法卡片与错误语法，验证局部渲染、折叠错误栏与手动修复：',
  '',
  '```iui',
  `<state count={1} />
<card>
  <title level={4}>部分有效卡片</title>
  <text size="sm" color="muted">即使下面存在未知组件和错误事件写法，这段内容仍应正常展示。</text>
</card>
<UnknownWidget foo="bar" />
<Button onClick={count += 1}>错误事件写法</Button>`,
  '```',
].join('\n')

const CASE5_LEGACY_LUMEN_UI = [
  '历史消息兼容验证（旧版 `lumen-ui` JSON 卡片）：',
  '',
  '```lumen-ui',
  JSON.stringify({
    version: 1,
    id: 'legacy-bar',
    type: 'barChart',
    props: {
      title: '历史行业 ROIC 对比（示例）',
      unit: '%',
      rows: [
        { label: '软件', value: 28 },
        { label: '消费品', value: 19 },
        { label: '制造业', value: 12 },
      ],
    },
    fallback: '软件 28%，消费品 19%，制造业 12%（示例）。',
  }),
  '```',
  '',
  '```lumen-ui',
  JSON.stringify({
    version: 1,
    id: 'legacy-sim',
    type: 'simulator',
    props: {
      title: '历史复利模拟器',
      formulaId: 'compound-monthly-end-v1',
      controls: [
        { id: 'monthly', label: '每月投入', min: 500, max: 5000, step: 500, value: 1000, unit: '元' },
        { id: 'years', label: '年限', min: 1, max: 20, step: 1, value: 10, unit: '年' },
        { id: 'annualRatePercent', label: '年化', min: 0, max: 12, step: 1, value: 6, unit: '%' },
      ],
      outputs: [
        { id: 'principal', label: '本金', unit: '元' },
        { id: 'future', label: '终值', unit: '元' },
      ],
    },
    fallback: '历史复利模拟卡片。',
  }),
  '```',
].join('\n')

interface SentLog {
  id: number
  at: string
  text: string
}

export function IuiLab({ embedded = false }: { embedded?: boolean }) {
  const [theme, setTheme] = useState<ThemeName>('light')
  const [width, setWidth] = useState<number>(360)
  const [busy, setBusy] = useState(false)

  // Case 1: token-by-token streaming state
  const [cursor, setCursor] = useState(0)
  const [playing, setPlaying] = useState(true)
  const done1 = cursor >= CASE1_SOURCE.length

  // Case 2: persistence remount key & inspector
  const [case2Mount, setCase2Mount] = useState(0)
  const [storedJson, setStoredJson] = useState<string>(() => {
    try {
      return localStorage.getItem(CASE2_KEY) ?? '（空）'
    } catch {
      return '（不可用）'
    }
  })

  // Case 4 & 5: simulated next-turn message log
  const [sentLogs, setSentLogs] = useState<SentLog[]>([])
  const logSeq = useRef(0)

  // Sync theme to <html> so CSS tokens, scrollbars, and theme colors update cleanly.
  useLayoutEffect(() => {
    if (embedded) return
    document.documentElement.dataset.theme = theme
  }, [theme, embedded])

  // Streaming replay timer for Case 1 (6 chars every 25ms).
  useEffect(() => {
    if (!playing || done1) return
    const timer = window.setInterval(() => {
      setCursor(prev => {
        const next = Math.min(CASE1_SOURCE.length, prev + 6)
        if (next >= CASE1_SOURCE.length) setPlaying(false)
        return next
      })
    }, 25)
    return () => window.clearInterval(timer)
  }, [playing, done1])

  // Periodically reflect persisted Case 2 state for visual inspection.
  useEffect(() => {
    const refresh = () => {
      try {
        setStoredJson(localStorage.getItem(CASE2_KEY) ?? '（空）')
      } catch {
        setStoredJson('（不可用）')
      }
    }
    refresh()
    const timer = window.setInterval(refresh, 400)
    return () => window.clearInterval(timer)
  }, [case2Mount])

  function handleSend(text: string) {
    if (busy) return
    const id = ++logSeq.current
    const at = new Date().toLocaleTimeString('zh-CN', { hour12: false })
    setSentLogs(prev => [{ id, at, text }, ...prev].slice(0, 12))
  }

  function resetCase2() {
    try {
      localStorage.removeItem(CASE2_KEY)
    } catch {}
    setStoredJson('（空）')
    setCase2Mount(n => n + 1)
  }

  const streamText = CASE1_SOURCE.slice(0, cursor)
  const fenceOpen = streamText.includes('```iui') && !streamText.slice(streamText.indexOf('```iui') + 6).includes('```')

  return (
    <div
      data-theme={embedded ? undefined : theme}
      className={cn(
        'text-ink',
        embedded ? 'min-w-0' : 'h-dvh overflow-y-auto bg-canvas px-3 py-4',
      )}
    >
      {!embedded ? (
        <header className="mx-auto mb-4 max-w-[820px] space-y-3">
          <div className="flex flex-wrap items-baseline gap-2">
            <h1 className="text-[17px] font-semibold">流式 IUI 演练页</h1>
            <span className="text-[12px] text-quiet">5 个验收用例 · 本地模拟 · 无外链</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {THEMES.map(item => (
              <button
                key={item.id}
                type="button"
                aria-pressed={theme === item.id}
                onClick={() => setTheme(item.id)}
                className={cn(
                  'rounded-full px-3 py-1 text-[12.5px]',
                  theme === item.id ? 'bg-ink text-brand-contrast' : 'bg-field text-secondary',
                )}
              >
                {item.label}
              </button>
            ))}
            <span className="mx-1 self-center text-edge-strong">|</span>
            {WIDTHS.map(value => (
              <button
                key={value}
                type="button"
                aria-pressed={width === value}
                onClick={() => setWidth(value)}
                className={cn(
                  'rounded-full px-2.5 py-1 text-[12.5px] tabular-nums',
                  width === value ? 'bg-ink text-brand-contrast' : 'bg-field text-secondary',
                )}
              >
                {value}px
              </button>
            ))}
            <label className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-field px-3 py-1 text-[12px] text-secondary">
              <input type="checkbox" checked={busy} onChange={e => setBusy(e.target.checked)} />
              模拟生成中（禁用 send 触发）
            </label>
          </div>
        </header>
      ) : (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {WIDTHS.map(value => (
            <button
              key={value}
              type="button"
              aria-pressed={width === value}
              onClick={() => setWidth(value)}
              className={cn(
                'rounded-full px-2.5 py-1 text-[12.5px] tabular-nums',
                width === value ? 'bg-ink text-brand-contrast' : 'bg-field text-secondary',
              )}
            >
              {value}px
            </button>
          ))}
          <label className="inline-flex items-center gap-1.5 rounded-full bg-field px-3 py-1 text-[12px] text-secondary">
            <input type="checkbox" checked={busy} onChange={e => setBusy(e.target.checked)} />
            模拟生成中（禁用 send 触发）
          </label>
        </div>
      )}

      <div
        className="mx-auto space-y-5 pb-10"
        style={{ width: '100%', maxWidth: width }}
        data-lab-viewport={width}
      >
        {/* Case 1: Streaming */}
        <section data-case="streaming-iui" className="min-w-0 overflow-hidden rounded-[14px] border border-(--separator) bg-surface p-3">
          <header className="mb-2 flex flex-wrap items-center gap-2">
            <h2 className="text-[13.5px] font-semibold">1. 逐 token 流式渲染</h2>
            <span className="ml-auto rounded-full bg-field px-2 py-0.5 text-[11px] text-quiet">
              {done1 ? '已完成' : fenceOpen ? '围栏未闭合 · 边流边画' : '流式中'}
            </span>
          </header>
          <div className="mb-2.5 flex flex-wrap gap-1.5 text-[11.5px]">
            <button
              type="button"
              onClick={() => setPlaying(p => !p)}
              className="rounded-full bg-field px-2.5 py-1 text-secondary"
            >
              {playing ? '暂停' : done1 ? '继续' : '恢复'}
            </button>
            <button
              type="button"
              onClick={() => { setCursor(0); setPlaying(true) }}
              className="rounded-full bg-field px-2.5 py-1 text-secondary"
            >
              重播流式
            </button>
            <button
              type="button"
              onClick={() => { setCursor(CASE1_SOURCE.length); setPlaying(false) }}
              className="rounded-full bg-field px-2.5 py-1 text-secondary"
            >
              立即完成
            </button>
            <span className="self-center text-quiet tabular-nums">
              {cursor}/{CASE1_SOURCE.length}
            </span>
          </div>
          <Markdown
            source={streamText}
            streaming={!done1}
            conversationId="lab-iui"
            messageId="case-1"
            theme={embedded ? undefined : theme}
            canSend={!busy}
            onSend={handleSend}
          />
        </section>

        {/* Case 2: Slider + derive + Chart + persistence */}
        <section data-case="slider-persist" className="min-w-0 overflow-hidden rounded-[14px] border border-(--separator) bg-surface p-3">
          <header className="mb-2 flex flex-wrap items-center gap-2">
            <h2 className="text-[13.5px] font-semibold">2. 滑块联动与状态持久化</h2>
            <span className="ml-auto text-[11px] text-quiet">storageKey: lab-iui:case-2:0</span>
          </header>
          <div className="mb-2 flex flex-wrap gap-1.5 text-[11.5px]">
            <button
              type="button"
              onClick={() => setCase2Mount(n => n + 1)}
              className="rounded-full bg-field px-2.5 py-1 text-secondary"
            >
              模拟刷新（重新挂载）
            </button>
            <button
              type="button"
              onClick={resetCase2}
              className="rounded-full bg-field px-2.5 py-1 text-secondary"
            >
              重置本地存储
            </button>
          </div>
          <Markdown
            key={case2Mount}
            source={CASE2_SOURCE}
            streaming={false}
            conversationId="lab-iui"
            messageId="case-2"
            theme={embedded ? undefined : theme}
            canSend={!busy}
            onSend={handleSend}
          />
          <p className="mt-2 break-all rounded-[9px] bg-field px-2.5 py-1.5 font-mono text-[11px] text-quiet" data-case2-storage="">
            {CASE2_KEY} = {storedJson}
          </p>
        </section>

        {/* Case 3: Mixed content */}
        <section data-case="mixed-content" className="min-w-0 overflow-hidden rounded-[14px] border border-(--separator) bg-surface p-3">
          <header className="mb-2">
            <h2 className="text-[13.5px] font-semibold">3. 单条回答混排（中文 + KaTeX + IUI + Shiki + 表格）</h2>
          </header>
          <Markdown
            source={CASE3_SOURCE}
            streaming={false}
            conversationId="lab-iui"
            messageId="case-3"
            theme={embedded ? undefined : theme}
            canSend={!busy}
            onSend={handleSend}
          />
        </section>

        {/* Case 4: Action loop */}
        <section data-case="action-loop" className="min-w-0 overflow-hidden rounded-[14px] border border-(--separator) bg-surface p-3">
          <header className="mb-2 flex items-center gap-2">
            <h2 className="text-[13.5px] font-semibold">4. send() / copy() / 安全外链闭环</h2>
            <span className="ml-auto text-[11px] text-quiet">{busy ? '已禁用 send' : '可触发 send'}</span>
          </header>
          <Markdown
            source={CASE4_SOURCE}
            streaming={false}
            conversationId="lab-iui"
            messageId="case-4"
            theme={embedded ? undefined : theme}
            canSend={!busy}
            onSend={handleSend}
          />
          <div className="mt-3 rounded-[10px] border border-(--color-edge) bg-field p-2.5" data-sent-log="">
            <div className="mb-1 flex items-center justify-between text-[11.5px] text-quiet">
              <span>模拟对话记录（{sentLogs.length}）</span>
              {sentLogs.length > 0 ? (
                <button type="button" onClick={() => setSentLogs([])} className="underline">清空</button>
              ) : null}
            </div>
            {sentLogs.length === 0 ? (
              <p className="text-[12px] text-quiet">点击组件内的「发送追问」或损坏块里的「修复组件」查看触发结果。</p>
            ) : (
              <ul className="space-y-1.5 text-[12px]">
                {sentLogs.map(entry => (
                  <li key={entry.id} className="rounded-[8px] bg-surface px-2.5 py-1.5">
                    <span className="mr-2 font-mono text-[10.5px] text-quiet">{entry.at}</span>
                    <span className="whitespace-pre-wrap break-words">{entry.text}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        {/* Case 5: Broken IUI + Legacy lumen-ui */}
        <section data-case="broken-and-legacy" className="min-w-0 overflow-hidden rounded-[14px] border border-(--separator) bg-surface p-3">
          <header className="mb-2">
            <h2 className="text-[13.5px] font-semibold">5. 损坏 iui 降级与旧 lumen-ui 历史兼容</h2>
          </header>
          <div className="space-y-4">
            <div data-subcase="broken-iui">
              <Markdown
                source={CASE5_BROKEN_IUI}
                streaming={false}
                conversationId="lab-iui"
                messageId="case-5a"
                theme={embedded ? undefined : theme}
                canSend={!busy}
                onSend={handleSend}
              />
            </div>
            <hr className="border-t border-(--separator)" />
            <div data-subcase="legacy-lumen-ui">
              <Markdown
                source={CASE5_LEGACY_LUMEN_UI}
                streaming={false}
                conversationId="lab-iui"
                messageId="case-5b"
                theme={embedded ? undefined : theme}
                canSend={!busy}
                onSend={handleSend}
              />
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}

if (typeof document !== 'undefined' && document.getElementById('lab') && location.pathname.endsWith('/iui.html')) {
  createRoot(document.getElementById('lab')!).render(
    <StrictMode>
      <IuiLab />
    </StrictMode>,
  )
}
