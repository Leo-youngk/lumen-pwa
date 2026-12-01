import { useMemo, useState } from 'react'
import { Sheet } from '@/components/Sheet'
import { extractHeadings, needsOutline } from '@/lib/outline'

/**
 * Outline for a long answer.
 *
 * Headings are located by text plus occurrence index inside the answer's own
 * DOM subtree, which keeps jumps correct while the reply is still streaming
 * and after it is reloaded from storage.
 */
export function AnswerOutline({ source, messageId }: { source: string; messageId: string }) {
  const [open, setOpen] = useState(false)
  const headings = useMemo(() => extractHeadings(source, messageId), [source, messageId])
  if (!needsOutline(source) || headings.length < 2) return null

  function jump(text: string, occurrence: number) {
    const container = document.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`)
    if (!container) return
    const matches = [...container.querySelectorAll<HTMLElement>('[data-lumen-heading]')]
      .filter(node => node.dataset.lumenHeading === text)
    const target = matches[occurrence]
    if (!target) return
    setOpen(false)
    target.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }

  const occurrences = new Map<string, number>()

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mb-1 -ml-1.5 inline-flex min-h-9 items-center gap-1 rounded-full px-2 text-[12.5px] text-quiet active:bg-(--separator)"
      >
        目录 · {headings.length} 节
      </button>
      <Sheet open={open} title="本篇目录" onClose={() => setOpen(false)}>
        <ol className="-mx-4">
          {headings.map(heading => {
            const count = occurrences.get(heading.text) ?? 0
            occurrences.set(heading.text, count + 1)
            return (
              <li key={heading.id}>
                <button
                  type="button"
                  onClick={() => jump(heading.text, count)}
                  style={{ paddingLeft: `${16 + (heading.level - 1) * 12}px` }}
                  className="flex min-h-11 w-full items-center pr-4 text-left text-[15px] leading-snug active:bg-(--separator)"
                >
                  <span className="truncate">{heading.text}</span>
                </button>
              </li>
            )
          })}
        </ol>
      </Sheet>
    </>
  )
}
