/**
 * Long-answer outline.
 *
 * Only real Markdown headings are collected — nothing is summarised by a model.
 * Anchors are stable across streaming appends because they combine the message
 * id with the heading's occurrence index inside that message, and fenced code
 * is skipped so a `# comment` inside a code block never becomes a heading.
 */

export interface OutlineEntry {
  id: string
  level: number
  text: string
  /** Character offset of the heading line in the source. */
  offset: number
}

const FENCE = /^\s{0,3}(```|~~~)/

export function extractHeadings(source: string, messageId: string): OutlineEntry[] {
  if (!source.includes('#')) return []
  const lines = source.split('\n')
  const entries: OutlineEntry[] = []
  let offset = 0
  let inFence = false
  let fenceMarker = ''
  const occurrences = new Map<string, number>()
  for (const line of lines) {
    const fence = FENCE.exec(line)
    if (fence) {
      if (!inFence) {
        inFence = true
        fenceMarker = fence[1]!
      } else if (fence[1] === fenceMarker) {
        inFence = false
        fenceMarker = ''
      }
      offset += line.length + 1
      continue
    }
    if (!inFence) {
      const match = /^\s{0,3}(#{1,6})\s+(.*\S)\s*$/.exec(line)
      if (match) {
        const text = match[2]!.replace(/\s*#+\s*$/, '').trim()
        const slug = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40)
        const base = `${messageId}--${slug || 'h'}`
        const count = occurrences.get(base) ?? 0
        occurrences.set(base, count + 1)
        entries.push({
          id: `${base}${count ? `-${count}` : ''}`,
          level: match[1]!.length,
          text,
          offset,
        })
      }
    }
    offset += line.length + 1
  }
  return entries
}

/** A long answer is one with real structure worth navigating. */
export function needsOutline(source: string): boolean {
  if (source.length < 900) return false
  return extractHeadings(source, 'probe').length >= 2
}

/** Character width of Chinese text drives the 1,500-character threshold. */
export function isLongAnswer(source: string): boolean {
  if (source.length >= 1500) return true
  return extractHeadings(source, 'probe').length >= 3
}
