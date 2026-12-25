/* Normalize only prose. A fenced example (including a longer outer fence) or
 * an inline code span is authored content: keep every byte, not just its $s. */
function math(text: string): string {
  return text
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, b: string) => '$$\n' + b.trim() + '\n$$')
    .replace(/\\\((.+?)\\\)/g, (_, b: string) => '$' + b.trim() + '$')
    .replace(/\$\$([^\n$]+?)\$\$/g, (_, b: string) => '$' + b.trim() + '$')
    .replace(/(^|[^\\$\w])\$(\d)/g, (_, lead: string, digit: string) => lead + '\\$' + digit)
}

function normalizeSpans(text: string): string {
  if (!text.includes('\x60')) return math(text)
  // Pair backtick runs by exact length in O(n), including multi-line spans.
  const runs = [...text.matchAll(/\x60+/g)]
  const links: number[] = [], last = new Map<number, number>()
  for (let i = runs.length - 1; i >= 0; i--) {
    const length = runs[i]![0].length
    links[i] = last.get(length) ?? -1; last.set(length, i)
  }
  const out: string[] = []
  let pos = 0
  for (let i = 0; i < runs.length; i++) {
    const end = links[i]!
    if (end < 0) continue
    const start = runs[i]!.index!, after = runs[end]!.index! + runs[end]![0].length
    out.push(math(text.slice(pos, start)), text.slice(start, after))
    pos = after; i = end
  }
  return out.join('') + math(text.slice(pos))
}

export function prepareMath(source: string): string {
  if (!/\$|\\[[(]/.test(source)) return source
  const output: string[] = [], prose: string[] = []
  function flush() { if (prose.length) { output.push(normalizeSpans(prose.join(''))); prose.length = 0 } }
  let closing: RegExp | undefined
  for (const m of source.matchAll(/[^\n]*(?:\n|$)/g)) {
    const row = m[0]
    if (!row) continue
    const line = row.replace(/[\r\n]+$/, '')
    if (closing) {
      output.push(row)
      if (closing.test(line)) closing = undefined
      continue
    }
    const open = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line)
    if (open && !(open[1]![0] === '\x60' && open[2]!.includes('\x60'))) {
      flush()
      const fence = open[1]!
      closing = new RegExp('^ {0,3}' + fence[0] + '{' + fence.length + ',}[ \\t]*$')
      output.push(row)
      continue
    }
    prose.push(row)
  }
  flush()
  return output.join('')
}
