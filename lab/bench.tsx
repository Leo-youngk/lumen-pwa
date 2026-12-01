/**
 * Streaming render benchmark.
 *
 * Two questions, measured rather than asserted:
 *
 * 1. Does a chunk re-render the whole message list? Compare one message against
 *    four hundred — if the cost is the same, the list is isolated.
 * 2. What does one visible update of a growing answer cost? That number against
 *    a 16.7 ms frame budget is the difference between smooth and stuttering.
 *
 * Usage: /lab/bench.html (dev only)
 */
import { StrictMode, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/styles/app.css'
import { AssistantBubble, UserBubble } from '@/components/Message'
import { endStream, pushStreamText, startStream } from '@/state/streamStore'
import type { Message } from '@/lib/store'

const PARAGRAPHS = [
  '资本回报率取决于企业创造利润的能力，以及为此投入多少资本。行业之间的差异，大部分可以用资产结构解释。',
  '软件的边际成本接近于零，扩容几乎不需要新增资本开支；制造业每一块钱的新增收入，背后都要有设备、厂房和存货。**这就是差距的来源**。',
  '判断标准比结论更重要，因为结论会过期，标准不会。一个人如果只会复述结论，换一个行业就失效了。',
  '因此，与其急着给出答案，不如先把问题描述清楚：要解决的是哪一类问题，谁承担代价，约束是什么。',
]

function body(seed: number, paragraphs: number): string {
  const parts: string[] = [`## 分析 ${seed}`]
  for (let i = 0; i < paragraphs; i++) parts.push(PARAGRAPHS[(seed + i) % PARAGRAPHS.length]!)
  parts.push('- 第一点\n- 第二点\n- 第三点')
  return parts.join('\n\n')
}

function makeMessages(count: number, paragraphs: number): Message[] {
  const list: Message[] = []
  for (let i = 0; i < count; i++) {
    list.push({
      id: `m${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: i % 2 === 0 ? `第 ${i} 个问题` : body(i, paragraphs),
      createdAt: Date.now() - (count - i) * 1000,
    })
  }
  return list
}

interface Row {
  label: string
  p50: number
  p95: number
  max: number
  samples: number
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!
}

function Bench() {
  const [rows, setRows] = useState<Row[]>([])
  const [messages, setMessages] = useState<Message[]>(() => makeMessages(400, 4))
  const answerRef = useRef('')

  // One visible update: append text to the store, then wait for the painted frame.
  const measureUpdate = useCallback((answerId: string, chunk: string) => new Promise<number>(resolve => {
    const begin = performance.now()
    pushStreamText(answerId, chunk)
    requestAnimationFrame(() => resolve(performance.now() - begin))
  }), [])

  const run = useCallback(async () => {
    const results: Row[] = []
    const answerId = 'bench'

    for (const [label, count, paragraphs] of [
      ['1 条消息 · 400 字', 1, 2],
      ['400 条消息 · 400 字', 400, 2],
      ['1 条消息 · 1600 字', 1, 6],
      ['400 条消息 · 1600 字', 400, 6],
    ] as const) {
      setMessages(makeMessages(count, paragraphs))
      await new Promise(resolve => setTimeout(resolve, 400))
      setMessages(prev => [...prev, {
        id: answerId, role: 'assistant', content: '', incomplete: true, createdAt: Date.now(),
      }])
      answerRef.current = body(999, paragraphs)
      startStream(answerId, '')
      await new Promise(resolve => setTimeout(resolve, 250))

      const samples: number[] = []
      // Grow the answer from empty to full in 24 visible steps.
      const text = answerRef.current
      const step = Math.ceil(text.length / 24)
      for (let offset = 0; offset < text.length; offset += step) {
        samples.push(await measureUpdate(answerId, text.slice(offset, offset + step)))
      }
      endStream(answerId)
      results.push({
        label,
        p50: percentile(samples, 50),
        p95: percentile(samples, 95),
        max: Math.max(...samples),
        samples: samples.length,
      })
      setRows([...results])
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    ;(window as unknown as { __benchRows: Row[] }).__benchRows = results
  }, [measureUpdate])

  useEffect(() => {
    void run()
  }, [run])

  return (
    <div className="mx-auto max-w-[680px] p-4 text-ink">
      <h1 className="mb-2 text-[17px] font-semibold">流式渲染基准</h1>
      <p className="mb-3 text-[12.5px] text-quiet">每格为一次可见更新的耗时（setState → 下一帧）。</p>
      <table data-bench className="mb-4 w-full text-[12px]">
        <thead>
          <tr className="text-left text-quiet">
            <th className="py-1">场景</th><th>p50</th><th>p95</th><th>max</th><th>n</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.label} className="border-t border-(--separator)">
              <td className="py-1">{row.label}</td>
              <td className="tabular-nums">{row.p50.toFixed(1)}</td>
              <td className="tabular-nums">{row.p95.toFixed(1)}</td>
              <td className="tabular-nums">{row.max.toFixed(1)}</td>
              <td className="tabular-nums text-quiet">{row.samples}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="border-t border-(--separator) pt-3">
        {messages.map((message, index) => (
          message.role === 'user'
            ? <UserBubble key={message.id} message={message} />
            : (
              <AssistantBubble
                key={message.id}
                message={message}
                streaming={false}
                compact={false}
                fontSize={16}
                lineHeight={1.65}
                paragraphSpacing={12}
              />
            )
        ))}
      </div>
    </div>
  )
}

createRoot(document.getElementById('lab')!).render(
  <StrictMode>
    <Bench />
  </StrictMode>,
)
