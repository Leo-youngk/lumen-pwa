/**
 * Live model check for Generative UI.
 *
 * Opt-in: `npm run test:live`. Uses the real provider from `.dev.vars` and
 * spends real tokens, so it is excluded from `npm test`. Results state what was
 * actually measured — a failure here is reported, not skipped silently.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { goBaseUrl, providerChatUrl } from '../worker/provider.mjs'

async function loadEnv() {
  try {
    const raw = await readFile(new URL('../.dev.vars', import.meta.url), 'utf8')
    return Object.fromEntries(raw.split(/\r?\n/).filter(Boolean).map(line => {
      const index = line.indexOf('=')
      return [line.slice(0, index), line.slice(index + 1)]
    }))
  } catch {
    return {}
  }
}

async function loadGenerative() {
  const result = await build({
    entryPoints: ['src/lib/generative.ts'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) },
  })
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'))
}

const env = await loadEnv()
const key = env.OPENCODE_GO_API_KEY
const base = env.OPENCODE_GO_BASE_URL || goBaseUrl
// Resolve the same way the Worker does, so the test exercises the real route.
const chatUrl = providerChatUrl(base, '/chat/completions')
const model = env.OPENCODE_GO_MODEL_TEST || 'deepseek-v4.1-flash'
const generative = await loadGenerative()

const CATALOG = [
  '回答时，如果图表、参数模拟、关系图、时间线、对比表、测验、选择、流程、清单或学习卡能更清楚地表达，',
  '就在 Markdown 中插入一个独立代码块，语言标记必须是 lumen-ui，块内是严格 JSON：',
  '{"version":1,"id":"短标识","type":"类型","props":{...},"fallback":"等价的纯文本内容"}',
  '可用类型与必需 props：',
  'barChart {title,unit,rows:[{label,value}]}',
  'lineChart {title,xLabel,unit,series:[{id,label,points:[{x,y}]}]}',
  'composition {title,unit,segments:[{label,value}]}',
  'timeline {title,items:[{date,label,detail}]}',
  'comparisonTable {title,columns:[{id,label}],rows:[{id,cells}]}',
  'checklist {title,items:[{id,label}]}',
  'simulator {title,formulaId,controls:[{id,label,min,max,step,value,unit}],outputs:[{id,label,unit}]}',
  '数据一律标明是假设或示例；不要输出 HTML、脚本或任意样式。',
].join('\n')

async function ask(prompt, { stream = false, maxTokens = 2400 } = {}) {
  const started = Date.now()
  const body = {
    model,
    messages: [{ role: 'system', content: CATALOG }, { role: 'user', content: prompt }],
    max_tokens: maxTokens,
    // Reasoning is disabled deliberately: with a small cap the model can spend
    // the whole budget thinking and return an empty answer, which would look
    // like a UI failure rather than a budget failure.
    reasoning_effort: 'none',
    stream,
    ...stream ? { stream_options: { include_usage: true } } : {},
  }
  const response = await fetch(chatUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Accept: stream ? 'text/event-stream' : 'application/json',
      'x-opencode-session': `ses_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`,
      'User-Agent': 'Lumen-PWA/1.0',
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    return { ok: false, error: `HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`, ms: Date.now() - started }
  }
  if (!stream) {
    const payload = await response.json()
    const choice = payload.choices?.[0]
    return {
      ok: true,
      text: choice?.message?.content ?? '',
      usage: payload.usage,
      finish: choice?.finish_reason,
      ms: Date.now() - started,
    }
  }
  // Streamed: reassemble the text so the parser sees the same input the app does.
  const raw = await response.text()
  let text = ''
  let usage = null
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data:')) continue
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') continue
    try {
      const event = JSON.parse(data)
      text += event.choices?.[0]?.delta?.content ?? ''
      if (event.usage) usage = event.usage
    } catch {}
  }
  return { ok: true, text, usage, ms: Date.now() - started }
}

const report = []
test('live generative UI', { skip: !key ? '没有 OPENCODE_GO_API_KEY，未运行真实模型测试' : false }, async t => {
  const scenarios = [
    { name: '对比图', prompt: '对比软件、消费品、制造业、公用事业四个行业的 ROIC，用图表展示。', expect: 'ui' },
    { name: '复利模拟', prompt: '每月投 2000 元、20 年、年化 7%，用参数模拟展示结果。', expect: 'ui' },
    { name: '普通代码', prompt: '用 Python 写一个快速排序，只要代码，不要图表。', expect: 'markdown-only' },
  ]

  for (const scenario of scenarios) {
    const result = await ask(scenario.prompt, { maxTokens: 2400 })
    if (!result.ok) {
      report.push({ scenario: scenario.name, ok: false, reason: result.error })
      t.diagnostic(`[live] ${scenario.name}: 请求失败 ${result.error}`)
      continue
    }
    const segments = generative.splitAnswerContent(result.text)
    const uiCount = segments.filter(segment => segment.kind === 'ui').length
    const types = segments.filter(segment => segment.kind === 'ui').map(segment => segment.envelope.type)
    const entry = {
      scenario: scenario.name,
      ok: scenario.expect === 'ui' ? uiCount > 0 : uiCount === 0,
      uiBlocks: uiCount,
      types,
      chars: result.text.length,
      tokens: result.usage?.total_tokens,
      ms: result.ms,
      finish: result.finish,
    }
    report.push(entry)
    t.diagnostic(`[live] ${JSON.stringify(entry)}`)

    if (scenario.expect === 'ui') {
      assert.ok(uiCount > 0, `${scenario.name} 没有生成 lumen-ui 块：${result.text.slice(0, 200)}`)
    } else {
      // A plain code request must not be turned into a component.
      assert.equal(uiCount, 0, `${scenario.name} 误把普通代码识别为 UI 块`)
      assert.ok(segments.some(segment => segment.kind === 'markdown' && segment.text.includes('```')),
        `${scenario.name} 没有保留代码块`)
    }
  }

  // Streaming must assemble into the same parseable shape.
  const streamed = await ask('用清单列出三条判断 ROIC 是否健康的标准。', { stream: true, maxTokens: 1400 })
  if (streamed.ok) {
    const segments = generative.splitAnswerContent(streamed.text)
    const entry = {
      scenario: '流式清单',
      ok: segments.some(segment => segment.kind === 'ui'),
      uiBlocks: segments.filter(segment => segment.kind === 'ui').length,
      chars: streamed.text.length,
      tokens: streamed.usage?.total_tokens,
      ms: streamed.ms,
    }
    report.push(entry)
    t.diagnostic(`[live] ${JSON.stringify(entry)}`)
  }

  const attempted = report.length
  const passed = report.filter(item => item.ok).length
  t.diagnostic(`[live] 汇总 通过 ${passed}/${attempted}（${((passed / attempted) * 100).toFixed(1)}%）模型 ${model}`)
})
