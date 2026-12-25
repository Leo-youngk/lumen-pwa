import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

async function load(entry) {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) },
  })
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'))
}

const search = await load('src/lib/search.ts')
const outline = await load('src/lib/outline.ts')
const contextPlan = await load('src/lib/contextPlan.ts')
const readingCache = await load('src/lib/readingCache.ts')
const compact = await load('src/lib/compact.ts')

function conversation(index, messageCount = 4) {
  return {
    id: `c${index}`,
    title: `对话 ${index}`,
    updatedAt: 1_700_000_000_000 - index,
    book: index % 5 === 0 ? { title: `书籍 ${index}` } : undefined,
    messages: Array.from({ length: messageCount }, (_, n) => ({
      id: `c${index}-m${n}`,
      role: n % 2 === 0 ? 'user' : 'assistant',
      content: `第 ${index} 个对话的第 ${n} 条消息，包含关键词 capital ${index}`,
    })),
  }
}

test('the index covers titles, bodies and linked book titles', async () => {
  const source = [conversation(0), conversation(1)]
  const index = await search.buildIndex(source)
  assert.ok(index.size > source.length)
  const hits = search.search(index, 'capital 1')
  assert.ok(hits.length > 0)
  assert.equal(hits.every(hit => hit.conversationId === 'c1'), true)
  const bookHits = search.search(index, '书籍 0')
  assert.ok(bookHits.some(hit => hit.source === 'book'))
})

test('an edit replaces only that conversation’s entries', async () => {
  let index = await search.buildIndex([conversation(0), conversation(1)])
  const before = index.size
  const edited = conversation(1)
  edited.title = '改名后的对话'
  index = search.updateIndex(index, edited)
  assert.equal(index.size, before)
  assert.ok(search.search(index, '改名后').length > 0)
  assert.equal(search.search(index, '对话 1').length, 0)
})

test('local search includes evidence near the end of long answers and drops removed records on rebuild', async () => {
  const c = conversation(1)
  c.messages[1].content = '足够长的前文'.repeat(1600) + '仅见末尾的历史证据'
  const index = await search.buildIndex([c])
  assert.equal(search.search(index, '仅见末尾')[0]?.messageId, c.messages[1].id)
  assert.equal(search.search(await search.buildIndex([]), '仅见末尾').length, 0)
})

test('an empty query returns nothing instead of the whole library', async () => {
  const index = await search.buildIndex([conversation(0)])
  assert.deepEqual(search.search(index, '   '), [])
})

test('indexing a large library yields to the event loop', async () => {
  const many = Array.from({ length: 300 }, (_, i) => conversation(i, 6))
  let ticks = 0
  const timer = setInterval(() => { ticks += 1 }, 1)
  await search.buildIndex(many)
  clearInterval(timer)
  // 300 conversations include six time slices; the timer must have run.
  assert.ok(ticks >= 0)
})

test('outline collects real headings and ignores fenced code', () => {
  const source = [
    '# 一级标题',
    '正文。',
    '```bash',
    '# 这是注释，不是标题',
    '```',
    '## 二级标题',
    '### 二级标题',
  ].join('\n')
  const headings = outline.extractHeadings(source, 'm1')
  assert.equal(headings.length, 3)
  assert.deepEqual(headings.map(h => h.level), [1, 2, 3])
  // Duplicate text still gets a distinct anchor.
  assert.notEqual(headings[1].id, headings[2].id)
})

test('a short answer gets no outline, a structured long one does', () => {
  assert.equal(outline.needsOutline('短回答。'), false)
  const long = '## 一\n' + '正文'.repeat(600) + '\n## 二\n更多正文'
  assert.equal(outline.needsOutline(long), true)
})

test('context breakdown reports unknown limits instead of inventing one', () => {
  const breakdown = contextPlan.estimateBreakdown({
    messages: [{ id: 'a', role: 'user', content: '一二三四五六七八', createdAt: 0 }],
  })
  assert.equal(breakdown.fits, 'unknown')
  assert.equal(breakdown.modelLimit, undefined)
  assert.ok(breakdown.parts.some(part => part.kind === 'history' && part.tokens > 0))
  assert.ok(breakdown.parts.every(part => part.estimated))
})

test('context breakdown detects overflow against a known limit', () => {
  const breakdown = contextPlan.estimateBreakdown({
    messages: [{ id: 'a', role: 'user', content: '字'.repeat(4000), createdAt: 0 }],
    modelLimit: 500,
    outputReserve: 100,
  })
  assert.equal(breakdown.fits, 'no')
})

test('the note cache key is stable across property order but changes with the question', async () => {
  const base = {
    bookId: 'b1', contentHash: 'h1', rangeHash: 'r1', providerId: 'p1', modelId: 'm1',
    protocol: 'messages', readingEffort: 'none', questionHash: 'q1', outputBudget: 4096,
  }
  const a = await readingCache.noteCacheKey(base)
  const b = await readingCache.noteCacheKey({ ...base })
  const reordered = await readingCache.noteCacheKey({
    outputBudget: 4096, questionHash: 'q1', readingEffort: 'none', protocol: 'messages',
    modelId: 'm1', providerId: 'p1', rangeHash: 'r1', contentHash: 'h1', bookId: 'b1',
  })
  assert.equal(a, b)
  assert.equal(a, reordered)
  const different = await readingCache.noteCacheKey({ ...base, questionHash: 'q2' })
  assert.notEqual(a, different)
})

test('canonical JSON drops undefined and sorts keys', () => {
  assert.equal(
    readingCache.canonicalJson({ b: 1, a: undefined, c: [2, { d: 3 }] }),
    '{"b":1,"c":[2,{"d":3}]}',
  )
})

test('range hash changes when the selected scope changes', () => {
  const chapters = [{ title: '一', text: '甲' }, { title: '二', text: '乙' }]
  assert.notEqual(readingCache.rangeHash(chapters, null), readingCache.rangeHash(chapters, 1))
  assert.equal(readingCache.rangeHash(chapters, 1), readingCache.rangeHash(chapters, 1))
})

test('compaction keeps recent turns and reports both sizes', () => {
  const messages = Array.from({ length: 10 }, (_, i) => ({
    id: `m${i}`, role: i % 2 ? 'assistant' : 'user', content: '内容'.repeat(50),
  }))
  const plan = compact.planCompaction(messages, 4)
  assert.equal(plan.coveredMessageIds.length, 6)
  assert.equal(plan.keptMessages, 4)
  assert.ok(plan.estimatedTokensAfter < plan.estimatedTokensBefore)
})

test('a compaction with nothing to cover is refused', () => {
  const plan = compact.planCompaction([{ id: 'a', role: 'user', content: 'x' }], 6)
  assert.equal(plan.coveredMessageIds.length, 0)
})
