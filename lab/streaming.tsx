/**
 * Streaming replay.
 *
 * Feeds each fixture one small chunk at a time, exactly the way an SSE stream
 * arrives, and reports what the finished message looks like. A completed answer
 * must render identically to the static case — if literal `**` survives here,
 * that is the bug people see.
 */
import { StrictMode, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../src/styles/app.css'
import { Markdown } from '@/components/Markdown'
import { CASES } from './markdown'

const CHUNK = 4
const TICK_MS = 16

function StreamingCase({ item }: { item: (typeof CASES)[number] }) {
  const [text, setText] = useState('')
  const [done, setDone] = useState(false)
  const offset = useRef(0)

  useEffect(() => {
    const timer = window.setInterval(() => {
      offset.current += CHUNK
      setText(item.source.slice(0, offset.current))
      if (offset.current >= item.source.length) {
        window.clearInterval(timer)
        setDone(true)
      }
    }, TICK_MS)
    return () => window.clearInterval(timer)
  }, [item.source])

  return (
    <section data-case={item.id} data-done={done} className="mb-4 rounded-[12px] border border-(--separator) p-3">
      <header className="mb-2 flex items-baseline gap-2">
        <h2 className="text-[13px] font-medium">{item.label}</h2>
        <span className="ml-auto text-[11px] text-quiet">{done ? '已完成' : '流式中'}</span>
      </header>
      <div data-answer="" className="text-[16px] leading-[1.65]">
        {/* `streaming` stays true while chunks arrive, then flips to false,
            which is exactly what the chat screen does. */}
        <Markdown source={text} streaming={!done} />
      </div>
    </section>
  )
}

function Lab() {
  return (
    <div className="mx-auto max-w-[680px] bg-canvas p-4 text-ink">
      <h1 className="mb-5 text-[17px] font-semibold">Markdown 流式回放</h1>
      {CASES.map(item => <StreamingCase key={item.id} item={item} />)}
    </div>
  )
}

createRoot(document.getElementById('lab')!).render(
  <StrictMode>
    <Lab />
  </StrictMode>,
)
