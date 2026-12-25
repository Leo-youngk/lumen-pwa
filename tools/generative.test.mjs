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

const iuiStorage = await load('src/lib/iuiStorage.ts')
const iuiTheme = await load('src/lib/iuiTheme.ts')
const { IUI_PROMPT_EXAMPLES, buildIuiSystemPrompt, mergeSystemPrompt } = await import('../worker/iui-prompt.mjs')
const { checkMarkup, repairMessage } = await import('@open-intelligent-ui/core/check')

test('IUI system prompt respects text-only, auto, visual-first, and appends to EPUB system', () => {
  assert.equal(buildIuiSystemPrompt('text-only'), '')
  assert.equal(buildIuiSystemPrompt(undefined), '')
  assert.equal(buildIuiSystemPrompt('unknown'), '')

  const auto = buildIuiSystemPrompt('auto')
  const visual = buildIuiSystemPrompt('visual-first')
  assert.match(auto, /意图路由（auto）/)
  assert.match(visual, /意图路由（visual-first）/)
  assert.match(auto, /```iui/)
  assert.match(auto, /on:click/)
  assert.ok(auto.length < 6000, `prompt should stay compact, got ${auto.length} chars`)

  const epubSystem = '本书第 3 章原文摘要：……'
  assert.equal(mergeSystemPrompt(epubSystem, 'text-only'), epubSystem)
  const merged = mergeSystemPrompt(epubSystem, 'auto')
  assert.ok(merged.startsWith(epubSystem + '\n\n'))
  assert.ok(merged.includes('# 交互式回答'))
})

test('every IUI prompt example passes checkMarkup with zero errors', () => {
  for (const [name, markup] of Object.entries(IUI_PROMPT_EXAMPLES)) {
    const result = checkMarkup(markup)
    assert.equal(result.ok, true, `${name} failed checkMarkup: ${JSON.stringify(result.issues)}`)
    assert.equal(result.errors, 0, `${name} had errors: ${JSON.stringify(result.issues)}`)
  }
})

test('broken IUI markup produces checkMarkup errors and actionable repairMessage', () => {
  const broken = `<state count={1} />\n<UnknownWidget foo="bar" />\n<Button onClick={count += 1}>bad</Button>`
  const result = checkMarkup(broken)
  assert.equal(result.ok, false)
  assert.ok(result.errors >= 1)
  const prompt = repairMessage(result)
  assert.ok(prompt.length > 20)
  assert.match(prompt, /UnknownWidget|onClick|on:click/)
})

test('isSafeExternalUrl blocks dangerous protocols and allows https/http/mailto', () => {
  assert.equal(iuiStorage.isSafeExternalUrl('https://example.com/path'), true)
  assert.equal(iuiStorage.isSafeExternalUrl('http://example.com'), true)
  assert.equal(iuiStorage.isSafeExternalUrl('mailto:hi@example.com'), true)
  assert.equal(iuiStorage.isSafeExternalUrl('javascript:alert(1)'), false)
  assert.equal(iuiStorage.isSafeExternalUrl('JAVASCRIPT:alert(1)'), false)
  assert.equal(iuiStorage.isSafeExternalUrl('data:text/html,<script>alert(1)</script>'), false)
  assert.equal(iuiStorage.isSafeExternalUrl('vbscript:msgbox(1)'), false)
  assert.equal(iuiStorage.isSafeExternalUrl('//evil.example/x'), false)
  assert.equal(iuiStorage.isSafeExternalUrl(''), false)
})

test('extractIuiFences indexes multiple iui fences and ignores ordinary code fences', () => {
  const source = [
    '```ts',
    'const x = 1',
    '```',
    '',
    '```iui',
    '<card><text>First</text></card>',
    '```',
    '',
    '```lumen-ui',
    '{}',
    '```',
    '',
    '```iui',
    '<card><text>Unclosed',
  ].join('\n')
  const fences = iuiStorage.extractIuiFences(source)
  assert.equal(fences.length, 2)
  assert.equal(fences[0].index, 0)
  assert.equal(fences[0].closed, true)
  assert.equal(fences[1].index, 1)
  assert.equal(fences[1].closed, false)
})

test('formatSendAction appends compact structured params cleanly', () => {
  assert.equal(iuiStorage.formatSendAction('继续分析'), '继续分析')
  assert.equal(iuiStorage.formatSendAction('继续分析', {}), '继续分析')
  assert.equal(iuiStorage.formatSendAction('按方案展开', { plan: 'balanced' }), '按方案展开\n（参数：{"plan":"balanced"}）')
})

test('plainAnswerText strips raw iui tags while preserving lumen-ui fallback', () => {
  const source = [
    '前文。',
    '',
    '```iui',
    '<state x={1} />',
    '<card><title>收益对比</title><text>稳健优先</text></card>',
    '```',
    '',
    '```lumen-ui',
    valid({ fallback: '历史卡片摘要' }),
    '```',
  ].join('\n')
  const plain = generative.plainAnswerText(source)
  assert.ok(plain.includes('前文'))
  assert.ok(plain.includes('收益对比'))
  assert.ok(plain.includes('稳健优先'))
  assert.ok(plain.includes('历史卡片摘要'))
  assert.ok(!plain.includes('<state'))
  assert.ok(!plain.includes('<card'))
  assert.ok(!plain.includes('"version"'))
})

test('all four Lumen themes map to valid IUI Design objects without external URLs', () => {
  for (const theme of ['light', 'dark', 'mono', 'cream']) {
    const design = iuiTheme.lumenIuiDesign(theme)
    assert.deepEqual(design.issues, [])
    assert.equal(iuiTheme.iuiSchemeForTheme(theme), theme === 'dark' ? 'dark' : 'light')
    assert.ok(!/https?:\/\//i.test(JSON.stringify(design)), `${theme} contains external URL`)
  }
})
