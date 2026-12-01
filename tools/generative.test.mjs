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

const generative = await load('src/lib/generative.ts')

const valid = (extra = {}) => JSON.stringify({
  version: 1,
  id: 'blk-1',
  type: 'barChart',
  props: { title: '示例', unit: '%', rows: [{ label: 'A', value: 1 }] },
  fallback: 'A 为 1。',
  ...extra,
})

test('a valid fenced block becomes a ui segment and surrounding text stays markdown', () => {
  const source = `前言。\n\n\`\`\`lumen-ui\n${valid()}\n\`\`\`\n\n后记。`
  const segments = generative.splitAnswerContent(source)
  assert.deepEqual(segments.map(s => s.kind), ['markdown', 'ui', 'markdown'])
  assert.equal(segments[1].envelope.type, 'barChart')
  assert.match(segments[0].text, /前言/)
  assert.match(segments[2].text, /后记/)
})

test('ordinary code fences are never parsed as UI', () => {
  const source = '```js\nconst a = 1\n```\n\n```json\n{"version":1}\n```'
  const segments = generative.splitAnswerContent(source)
  assert.equal(segments.length, 1)
  assert.equal(segments[0].kind, 'markdown')
  assert.match(segments[0].text, /const a = 1/)
})

test('multiple blocks in one answer are all rendered, capped at eight', () => {
  const one = '```lumen-ui\n' + valid() + '\n```'
  const source = Array.from({ length: 10 }, () => one).join('\n\n')
  const segments = generative.splitAnswerContent(source)
  assert.equal(segments.filter(s => s.kind === 'ui').length, 8)
})

test('invalid JSON, unknown types, and dangerous keys fall back to readable text', () => {
  const cases = [
    '```lumen-ui\n{broken json\n```',
    '```lumen-ui\n' + valid({ type: 'remoteShell' }) + '\n```',
    '```lumen-ui\n' + valid({ version: 2 }) + '\n```',
    '```lumen-ui\n' + JSON.stringify({ version: 1, id: 'x', type: 'barChart', props: { constructor: {} }, fallback: 'x' }) + '\n```',
    '```lumen-ui\n' + valid({ fallback: '' }) + '\n```',
  ]
  for (const source of cases) {
    const segments = generative.splitAnswerContent(source)
    assert.equal(segments.every(segment => segment.kind === 'markdown'), true, source)
  }
})

test('a block larger than 32 KiB is rejected instead of rendered', () => {
  const big = valid({ props: { rows: Array.from({ length: 3000 }, (_, i) => ({ label: 'row' + i, value: i })) } })
  assert.ok(big.length > 32 * 1024)
  const segments = generative.splitAnswerContent('```lumen-ui\n' + big + '\n```')
  assert.equal(segments.every(segment => segment.kind === 'markdown'), true)
})

test('text after a rejected block still reaches the reader', () => {
  const source = '```lumen-ui\n{broken\n```\n\n后面的正文仍在。'
  const segments = generative.splitAnswerContent(source)
  assert.ok(segments.some(segment => segment.kind === 'markdown' && segment.text.includes('后面的正文仍在')))
})

test('streaming prefixes keep the unfinished fence out of the renderer', () => {
  const partial = '开头。\n\n```lumen-ui\n{"version":1,"id":"x","type":"barCh'
  const segments = generative.splitAnswerContent(partial)
  assert.equal(segments.every(segment => segment.kind === 'markdown'), true)
})

test('component enablement honours mode and per-type switches', () => {
  assert.equal(generative.componentEnabled({ generativeUiMode: 'auto' }, 'barChart'), true)
  assert.equal(generative.componentEnabled({ generativeUiMode: 'text-only' }, 'barChart'), false)
  assert.equal(generative.componentEnabled({ generativeUiMode: 'auto', generativeUiComponents: { barChart: false } }, 'barChart'), false)
  assert.equal(generative.componentEnabled({ generativeUiMode: 'auto', generativeUiComponents: { barChart: false } }, 'quiz'), true)
})
