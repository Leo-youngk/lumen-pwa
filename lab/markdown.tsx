/**
 * Markdown rendering fixtures.
 *
 * Each case is a snippet of the kind a model actually produces. The page also
 * reports, per case, whether any literal Markdown syntax survived into the
 * rendered text — that is the regression this file exists to catch.
 */
import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/styles/app.css'
import { Markdown } from '@/components/Markdown'

export interface MarkdownCase {
  id: string
  label: string
  note: string
  source: string
  /** A completed answer must not leave this syntax visible. */
  mustNotContain?: string[]
}

export const CASES: MarkdownCase[] = [
  {
    id: 'bold-sentence',
    label: '句子开头的加粗',
    note: '`**` 紧跟中文',
    source: '**资本回报率**取决于企业创造利润的能力，以及为此投入多少资本。',
    mustNotContain: ['**'],
  },
  {
    id: 'bold-middle',
    label: '句中的加粗',
    note: '两侧都是中文',
    source: '关键的一点是**边际成本**，它决定了规模扩张之后还能不能保持回报。',
    mustNotContain: ['**'],
  },
  {
    id: 'bold-punct',
    label: '加粗后接中文标点',
    note: '`**` 紧贴 `，`',
    source: '这是**最重要的结论**，也是最容易被忽略的一条。',
    mustNotContain: ['**'],
  },
  {
    id: 'bold-list',
    label: '列表里的加粗',
    note: '连字符 + `**`',
    source: [
      '- **软件**：边际成本低，资本占用轻。',
      '- **制造业**：重资产，回报对产能利用率敏感。',
      '- **公用事业**：受监管，回报贴近资本成本。',
    ].join('\n'),
    mustNotContain: ['**'],
  },
  {
    id: 'bold-mixed',
    label: '加粗与斜体混排',
    note: '`**` 与 `*` 相邻',
    source: '**粗体**后面是*斜体*，再回到普通文字，然后是**又一个粗体**。',
    mustNotContain: ['**'],
  },
  {
    id: 'bold-price',
    label: '含美元符号的句子',
    note: '`$` 触发公式预处理',
    source: '**重点**：如果单价从 $100 降到 $85，销量要涨多少才能持平？',
    mustNotContain: ['**'],
  },
  {
    id: 'math-inline',
    label: '行内公式与加粗共存',
    note: '`$x$` + `**`',
    source: '当 $r = 0$ 时，终值**等于本金**，收益为零。',
    mustNotContain: ['**', '$$'],
  },
  {
    id: 'math-block',
    label: '独立公式块',
    note: '`$$` 围栏',
    source: ['复利公式：', '', '$$', 'F = P(1 + r)^n', '$$', '', '其中 **n** 是期数。'].join('\n'),
    mustNotContain: ['**', '$$'],
  },
  {
    id: 'table',
    label: '表格',
    note: 'GFM 表格 + 数字',
    source: [
      '| 行业 | ROIC | 资本强度 |',
      '| --- | ---: | --- |',
      '| 软件 | 28% | 低 |',
      '| 消费品 | 19% | 中 |',
      '| 制造业 | 12% | 高 |',
    ].join('\n'),
    mustNotContain: ['|', '---'],
  },
  {
    id: 'code',
    label: '代码块',
    note: '围栏 + 语言',
    source: ['计算方式：', '', '```python', 'def roic(nopat, capital):', '    return nopat / capital', '```', '', '调用时注意 **分母用期初期末均值**。'].join('\n'),
    mustNotContain: ['```', '**'],
  },
  {
    id: 'quote',
    label: '引用块',
    note: '大于号 + 加粗',
    source: ['> 判断标准比结论更重要，因为**结论会过期**，标准不会。', '', '这句话值得反复读。'].join('\n'),
    mustNotContain: ['**', '>'],
  },
  {
    id: 'nested-list',
    label: '嵌套列表',
    note: '两级 + 数字',
    source: [
      '1. 先确定边界',
      '   - 你要解决的是哪一类问题',
      '   - 谁承担代价',
      '2. 再看约束',
      '   - 时间、成本、可逆性各占多少权重',
    ].join('\n'),
  },
  {
    id: 'long-paragraph',
    label: '长段落排版',
    note: '中文密度与行高',
    source: [
      '阅读的意义不只是获得知识，还在于理解他人如何看待这个世界。真正的思考始于我们对习以为常的事物产生疑问：为什么这个数要这样算，为什么这条规则存在，为什么大多数人这样做。',
      '',
      '当一个问题被反复追问到第三层，往往会露出它真正的形状——**它可能根本不是技术问题**，而是关于取舍的问题。',
      '',
      '因此，与其急着给结论，不如先把问题描述清楚。描述本身就是一种理解。',
    ].join('\n'),
    mustNotContain: ['**'],
  },
  {
    id: 'inline-code',
    label: '行内代码',
    note: '反引号在中文中',
    source: '把 `annualRatePercent` 改成 `annualRate` 之后，**单位也要跟着改**。',
    mustNotContain: ['**', '`'],
  },
  {
    id: 'link',
    label: '链接',
    note: '中文锚点',
    source: '参考 [资本回报率的定义](https://example.com/roic)，**别只看单年**。',
    mustNotContain: ['**'],
  },
  {
    id: 'ui-block',
    label: 'UI 块夹在正文中',
    note: '单个 Markdown 树',
    source: [
      '以下是行业对比：',
      '',
      '```lumen-ui',
      JSON.stringify({
        version: 1, id: 'roic', type: 'barChart',
        props: { title: '行业 ROIC（示例）', unit: '%', rows: [{ label: '软件', value: 28 }, { label: '制造业', value: 12 }] },
        fallback: '软件 28%，制造业 12%（示例）。',
      }),
      '```',
      '',
      '**结论**：软件行业最高，但差距主要来自资产结构。',
    ].join('\n'),
    mustNotContain: ['**', 'lumen-ui', '"version"'],
  },
  {
    id: 'ui-in-list',
    label: 'UI 块在列表之间',
    note: '列表上下文不能丢',
    source: [
      '1. 先看结构',
      '',
      '```lumen-ui',
      JSON.stringify({
        version: 1, id: 'steps', type: 'checklist',
        props: { title: '待确认', items: [{ id: 'a', label: '口径' }, { id: 'b', label: '数据' }] },
        fallback: '待确认：口径、数据。',
      }),
      '```',
      '',
      '2. 再看**约束**',
    ].join('\n'),
    mustNotContain: ['**', 'lumen-ui'],
  },
  {
    id: 'ui-invalid',
    label: 'UI 块校验失败',
    note: '不能输出原始 JSON',
    source: ['前文。', '', '```lumen-ui', '{"version":1,"type":"remoteShell"}', '```', '', '后文。'].join('\n'),
    mustNotContain: ['remoteShell', '"version"', 'lumen-ui'],
  },
  {
    id: 'streaming-open',
    label: '流式未闭合',
    note: '`**` 还没收到结尾',
    source: '关键的一点是**边际成本',
    // A half-received answer is allowed to show the marker; it must resolve
    // once streaming finishes. Recorded here so the behaviour is intentional.
  },
]

function Lab() {
  const [results, setResults] = useState<Record<string, { text: string; leaked: string[] }>>({})

  useEffect(() => {
    const next: typeof results = {}
    for (const item of CASES) {
      const node = document.querySelector(`[data-case="${item.id}"] [data-answer]`)
      const text = node?.textContent ?? ''
      const leaked = (item.mustNotContain ?? []).filter(marker => text.includes(marker))
      next[item.id] = { text: text.slice(0, 120), leaked }
    }
    setResults(next)
    ;(window as unknown as { __mdResults: unknown }).__mdResults = next
  }, [])

  return (
    <div className="mx-auto max-w-[680px] bg-canvas p-4 text-ink">
      <h1 className="mb-1 text-[17px] font-semibold">Markdown 排版回归</h1>
      <p className="mb-5 text-[12.5px] text-quiet">
        每个用例都是模型真实会写出的片段。右侧标记为该用例残留的字面语法。
      </p>
      {CASES.map(item => {
        const result = results[item.id]
        const bad = Boolean(result?.leaked.length)
        return (
          <section
            key={item.id}
            data-case={item.id}
            className={`mb-4 rounded-[12px] border p-3 ${bad ? 'border-danger' : 'border-(--separator)'}`}
          >
            <header className="mb-2 flex items-baseline gap-2">
              <h2 className="text-[13px] font-medium">{item.label}</h2>
              <span className="text-[11.5px] text-quiet">{item.note}</span>
              <span className="ml-auto text-[11px] text-quiet">
                {result ? (bad ? `残留 ${result.leaked.join(' ')}` : '通过') : ''}
              </span>
            </header>
            <div data-answer="" className="text-[16px] leading-[1.65]">
              <Markdown source={item.source} streaming={false} />
            </div>
          </section>
        )
      })}
    </div>
  )
}

createRoot(document.getElementById('lab')!).render(
  <StrictMode>
    <Lab />
  </StrictMode>,
)
