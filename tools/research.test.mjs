import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import worker from '../worker/index.mjs'
import { libraryServer } from '../server/agy/service.mjs'
import { agentRuntime } from '../server/agy/agent.mjs'
import {
  validatePublicUrl,
  canonicalizeUrl,
  detectAccessIssue,
} from '../worker/research/url-safety.mjs'
import {
  htmlToMarkdown,
  jatsXmlToMarkdown,
  sliceDocumentWindow,
} from '../worker/research/extract.mjs'
import { SourceLedger, executeLumenTool } from '../worker/research/tools.mjs'
import { continuationWriter } from '../src/lib/continuation.ts'

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const compiled = await build({
  entryPoints: ['src/lib/api.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
})
const { LumenClient } = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64')
)

const ENV = {
  APP_ACCESS_TOKEN: 'research-test-token',
  OPENCODE_GO_API_KEY: 'sk-test-only',
  OPENCODE_GO_BASE_URL: 'https://api.example.test/v1',
}

async function authCookie(env = ENV) {
  const res = await worker.fetch(
    new Request('https://lumen.example/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: env.APP_ACCESS_TOKEN }),
    }),
    env,
  )
  return res.headers.get('Set-Cookie').split(';')[0]
}

function sseResponse(events) {
  const payload = events.map(e => (typeof e === 'string' ? e : `data: ${JSON.stringify(e)}\n\n`)).join('')
  return new Response(payload, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  })
}

function parseSse(body) {
  return body
    .split('\n\n')
    .filter(chunk => chunk.startsWith('data: '))
    .map(chunk => JSON.parse(chunk.slice(6)))
}

/* ----------------------------------------------------------- 1. URL safety */

test('url-safety blocks loopback, private ranges, cloud metadata, fake-IP, obfuscated IPs, credentials, and non-HTTP schemes', () => {
  const blocked = [
    'http://127.0.0.1/secret',
    'http://localhost:8080/admin',
    'http://[::1]/local',
    'http://10.0.0.1/internal',
    'http://172.16.1.1/internal',
    'http://192.168.1.1/router',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.0.1/cgnat',
    'http://198.18.0.5/mihomo-fake-ip',
    'http://[fc00::1]/ula',
    'http://[fe80::1]/link-local',
    'http://2130706433/int-loopback',
    'http://0x7f000001/hex-loopback',
    'https://user:pass@example.com/private',
    'file:///etc/passwd',
    'javascript:alert(1)',
  ]
  for (const url of blocked) {
    assert.equal(validatePublicUrl(url).ok, false, `expected blocked: ${url}`)
  }

  const safe = validatePublicUrl('https://arxiv.org/html/2501.00001v1?utm_source=x&id=42#sec1')
  assert.equal(safe.ok, true)
  assert.equal(safe.url.hostname, 'arxiv.org')
  assert.equal(
    canonicalizeUrl('https://arxiv.org/html/2501.00001v1?utm_source=x&fbclid=1&id=42#sec1'),
    'https://arxiv.org/html/2501.00001v1?id=42',
  )
})

test('detectAccessIssue identifies Cloudflare challenges, Jina 403 banners, and paywalls without false positives', () => {
  const cf = detectAccessIssue('Just a moment... Checking if the site connection is secure cf-browser-verification', 403)
  assert.equal(cf.blocked, true)
  assert.equal(cf.reason, 'blocked')

  const jina403 = detectAccessIssue('Title: Access Denied\nWarning: Target URL returned error 403: Forbidden\nPlease verify you are a human', 200)
  assert.equal(jina403.blocked, true)
  assert.equal(jina403.reason, 'blocked')

  const paywall = detectAccessIssue('Subscribe to continue reading this article. Already a subscriber? Sign in to access the full text.', 402)
  assert.equal(paywall.blocked, true)
  assert.equal(paywall.reason, 'paywalled')

  const normal = detectAccessIssue('This peer-reviewed paper analyzes scroll compressor axial compliance and back-pressure chamber pressure balance.', 200)
  assert.equal(normal.blocked, false)
})

/* ----------------------------------------------------------- 2. Extraction */

test('htmlToMarkdown preserves headings, tables, code, and KaTeX math while stripping navigation chrome', () => {
  const html = `<!doctype html><html><head><title>Scroll Back-Pressure Study</title></head><body>
    <header><nav><a href="/">Home</a><a href="/login">Sign In</a></nav></header>
    <div class="cookie-banner">Accept cookies to continue</div>
    <main><article>
      <h1>Back-Pressure Chamber Modeling</h1>
      <p>The axial balance equation relates gas force and back-pressure sealing force.</p>
      <span class="katex"><math><annotation encoding="application/x-tex">F_{bp} = p_{bp} A_{bp}</annotation></math></span>
      <table><thead><tr><th>Regime</th><th>Efficiency</th></tr></thead><tbody><tr><td>Optimal</td><td>92%</td></tr></tbody></table>
      <pre><code class="language-python">def balance(p_bp, area):\n    return p_bp * area</code></pre>
    </article></main>
    <footer>Copyright 2026</footer>
  </body></html>`
  const extracted = htmlToMarkdown(html, 'https://example.org/scroll')
  assert.equal(extracted.isLikelyJsShell, false)
  assert.match(extracted.markdown, /# Back-Pressure Chamber Modeling/)
  assert.match(extracted.markdown, /F_\{bp\} = p_\{bp\} A_\{bp\}/)
  assert.match(extracted.markdown, /\| Regime \| Efficiency \|/)
  assert.match(extracted.markdown, /```python/)
  assert.doesNotMatch(extracted.markdown, /Accept cookies/)
  assert.doesNotMatch(extracted.markdown, /Copyright 2026/)

  const spa = htmlToMarkdown(
    '<!doctype html><html><body><div id="root"></div><noscript>Please enable JavaScript to view this app.</noscript><script src="/app.js"></script></body></html>',
    'https://spa.example.org/',
  )
  assert.equal(spa.isLikelyJsShell, true)
})

test('jatsXmlToMarkdown and sliceDocumentWindow parse PMC full text and paginate cleanly', () => {
  const xml = `<?xml version="1.0"?><article><front><article-meta>
    <title-group><article-title>Scroll Compressor Axial Force Study</article-title></title-group>
    <contrib-group><contrib><name><surname>Zhang</surname><given-names>Wei</given-names></name></contrib></contrib-group>
    <abstract><p>Back-pressure control stabilizes orbiting scroll overturning moments.</p></abstract>
  </article-meta></front><body>
    <sec><title>1. Introduction</title><p>${'Axial sealing requires precise intermediate pressure. '.repeat(25)}</p></sec>
    <sec><title>2. Results</title><p>${'Volumetric efficiency peaked at 94.2 percent under nominal load. '.repeat(25)}</p></sec>
  </body></article>`
  const doc = jatsXmlToMarkdown(xml)
  assert.equal(doc.title, 'Scroll Compressor Axial Force Study')
  assert.match(doc.markdown, /## Abstract/)
  assert.match(doc.markdown, /## 1\. Introduction/)
  assert.match(doc.markdown, /## 2\. Results/)

  const p1 = sliceDocumentWindow(doc.markdown, 0, 1400)
  assert.equal(p1.hasMore, true)
  assert.ok(p1.nextStartChar > 0)
  const p2 = sliceDocumentWindow(doc.markdown, p1.nextStartChar, 5000)
  assert.equal(p2.hasMore, false)
  assert.match(p1.excerpt + '\n' + p2.excerpt, /94\.2 percent/)
})

test('SourceLedger seeds prior sources, upgrades status cleanly, and preserves verification honesty', () => {
  const ledger = new SourceLedger([
    { url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC12345/', title: 'Prior Scroll Paper', status: 'fetched_partial' },
  ])
  assert.equal(ledger.list.length, 1)
  assert.equal(ledger.list[0].status, 'fetched_partial')
  assert.match(ledger.priorContextNote(), /PMC12345/)

  // Registering same URL from a search result must not downgrade fetched_partial to searched
  ledger.record({ url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC12345/', title: 'Prior Scroll Paper', status: 'searched' })
  assert.equal(ledger.list[0].status, 'fetched_partial')

  // Upgrading to fetched_full succeeds
  ledger.record({ url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC12345/', title: 'Prior Scroll Paper', status: 'fetched_full' })
  assert.equal(ledger.list[0].status, 'fetched_full')
  assert.equal(ledger.exportCurrent()[0].status, 'fetched_full')
})

/* --------------------------------------------- 3. Multi-protocol tool loops */

test('Chat Completions multi-round tool loop preserves DeepSeek reasoning_content, executes tools, emits research/sources, and merges usage', async t => {
  const cookie = await authCookie()
  const upstreamPayloads = []
  let modelCalls = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = String(url)
    if (u.startsWith('https://api.example.test/v1/chat/completions')) {
      upstreamPayloads.push(JSON.parse(init.body))
      modelCalls++
      if (modelCalls === 1) {
        return sseResponse([
          { choices: [{ delta: { reasoning_content: 'Need to search scroll compressor paper first.' } }] },
          {
            choices: [{
              delta: {
                tool_calls: [{
                  index: 0,
                  id: 'call_fetch_1',
                  type: 'function',
                  function: { name: 'web_fetch', arguments: '{"url":"https://docs.example.org/scroll-paper"}' },
                }],
              },
            }],
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 120, completion_tokens: 40, total_tokens: 160 } },
          'data: [DONE]\n\n',
        ])
      }
      return sseResponse([
        { choices: [{ delta: { content: '根据已阅读的原文 [1]，背压腔用于平衡轴向气体力。' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 480, completion_tokens: 90, total_tokens: 570 } },
        'data: [DONE]\n\n',
      ])
    }
    if (u === 'https://docs.example.org/scroll-paper') {
      return new Response(
        '<html><head><title>Scroll Back-Pressure Guide</title></head><body><main><article><h1>Scroll Back-Pressure</h1><p>' +
        'The intermediate back-pressure chamber balances axial gas separation forces while minimizing tip friction. '.repeat(8) +
        '</p></article></main></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      )
    }
    throw new Error('Unexpected fetch: ' + u)
  })

  const res = await worker.fetch(
    new Request('https://lumen.example/api/chat', {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'deepseek-v4-pro',
        reply_profile: 'knowledge-v1',
        web_tools: true,
        messages: [{ role: 'user', content: '请帮我阅读 https://docs.example.org/scroll-paper' }],
      }),
    }),
    ENV,
  )
  assert.equal(res.status, 200)
  const events = parseSse(await res.text())
  assert.equal(modelCalls, 2)
  assert.ok(upstreamPayloads[0].tools.some(tool => tool.function?.name === 'web_fetch'))
  // Round 2 assistant message must carry reasoning_content + tool_calls for DeepSeek compatibility
  const round2Assistant = upstreamPayloads[1].messages.find(m => m.role === 'assistant' && m.tool_calls)
  assert.equal(round2Assistant.reasoning_content, 'Need to search scroll compressor paper first.')
  const round2Tool = upstreamPayloads[1].messages.find(m => m.role === 'tool')
  assert.equal(round2Tool.tool_call_id, 'call_fetch_1')
  assert.match(round2Tool.content, /balances axial gas separation forces/)

  assert.ok(events.some(e => e.type === 'research' && e.phase === 'start'))
  assert.ok(events.some(e => e.type === 'research' && e.phase === 'done' && e.results[0].ok === true))
  const sourcesEvent = events.find(e => e.type === 'sources')
  assert.equal(sourcesEvent.sources[0].url, 'https://docs.example.org/scroll-paper')
  assert.equal(sourcesEvent.sources[0].status, 'fetched_full')
  const usageEv = events.find(e => e.type === 'usage')
  assert.equal(usageEv.input, 600)
  assert.equal(usageEv.output, 130)
  assert.equal(usageEv.total, 730)
})

test('OpenAI Responses, Anthropic Messages (with thinking+signature), and Gemini Native (with thoughtSignature) all execute shared web tools cleanly', async t => {
  const cookie = await authCookie()
  const seenBodies = { responses: [], messages: [], gemini: [] }
  const counts = { responses: 0, messages: 0, gemini: 0 }

  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = String(url)
    if (u === 'https://docs.example.org/spec') {
      return new Response('# Protocol Spec\n\nVerified live body text for cross-protocol tool calling.\n'.repeat(6), {
        status: 200,
        headers: { 'Content-Type': 'text/markdown; charset=utf-8' },
      })
    }
    if (u.endsWith('/responses')) {
      seenBodies.responses.push(JSON.parse(init.body))
      counts.responses++
      if (counts.responses === 1) {
        return sseResponse([
          { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', call_id: 'fc_1', name: 'web_fetch', arguments: '' } },
          { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"url":"https://docs.example.org/spec"}' },
          { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 100, output_tokens: 20 } } },
        ])
      }
      return sseResponse([
        { type: 'response.output_text.delta', delta: 'Responses verified.' },
        { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 200, output_tokens: 30 } } },
      ])
    }
    if (u.endsWith('/messages')) {
      seenBodies.messages.push(JSON.parse(init.body))
      counts.messages++
      if (counts.messages === 1) {
        return sseResponse([
          { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Reading spec first.' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig_abc123' } },
          { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'web_fetch', input: {} } },
          { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"url":"https://docs.example.org/spec"}' } },
          { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 45 } },
          { type: 'message_stop' },
        ])
      }
      return sseResponse([
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Anthropic verified.' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 25 } },
        { type: 'message_stop' },
      ])
    }
    if (u.includes(':streamGenerateContent')) {
      seenBodies.gemini.push(JSON.parse(init.body))
      counts.gemini++
      if (counts.gemini === 1) {
        return sseResponse([
          {
            candidates: [{
              content: {
                role: 'model',
                parts: [{
                  thoughtSignature: 'gem_sig_999',
                  functionCall: { name: 'web_fetch', args: { url: 'https://docs.example.org/spec' } },
                }],
              },
              finishReason: 'STOP',
            }],
          },
        ])
      }
      return sseResponse([
        { candidates: [{ content: { role: 'model', parts: [{ text: 'Gemini verified.' }] }, finishReason: 'STOP' }] },
      ])
    }
    throw new Error('Unexpected fetch: ' + u)
  })

  // 1. OpenAI Responses
  const r1 = await worker.fetch(new Request('https://lumen.example/api/chat', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Api-Base': 'https://api.openai.com/v1', 'X-Api-Key': 'sk-1', 'X-Api-Protocol': 'responses' },
    body: JSON.stringify({ model: 'gpt-5', reply_profile: 'knowledge-v1', web_tools: true, messages: [{ role: 'user', content: 'read spec' }] }),
  }), ENV)
  const e1 = parseSse(await r1.text())
  assert.ok(e1.some(e => e.type === 'text' && e.text.includes('Responses verified.')))
  assert.ok(seenBodies.responses[1].input.some(item => item.type === 'function_call_output' && item.call_id === 'fc_1'))

  // 2. Anthropic Messages (also verify dynamic thinking budget scaling > 1024)
  const r2 = await worker.fetch(new Request('https://lumen.example/api/chat', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Api-Base': 'https://api.anthropic.com/v1', 'X-Api-Key': 'sk-ant', 'X-Api-Protocol': 'messages' },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      reply_profile: 'knowledge-v1',
      reasoning_effort: 'on',
      max_tokens: 24576,
      web_tools: true,
      messages: [{ role: 'user', content: 'read spec' }],
    }),
  }), ENV)
  const e2 = parseSse(await r2.text())
  assert.ok(e2.some(e => e.type === 'text' && e.text.includes('Anthropic verified.')))
  assert.ok(seenBodies.messages[0].thinking.budget_tokens >= 8000, 'Anthropic thinking budget should scale dynamically')
  const round2AnthAssistant = seenBodies.messages[1].messages.find(m => m.role === 'assistant')
  assert.equal(round2AnthAssistant.content[0].signature, 'sig_abc123')
  assert.equal(round2AnthAssistant.content[1].type, 'tool_use')

  // 3. Gemini Native (verify thoughtSignature echoed back)
  const r3 = await worker.fetch(new Request('https://lumen.example/api/chat', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-Api-Base': 'https://generativelanguage.googleapis.com/v1beta', 'X-Api-Key': 'gem-key', 'X-Api-Protocol': 'gemini' },
    body: JSON.stringify({ model: 'gemini-2.5-pro', reply_profile: 'knowledge-v1', web_tools: true, messages: [{ role: 'user', content: 'read spec' }] }),
  }), ENV)
  const e3 = parseSse(await r3.text())
  assert.ok(e3.some(e => e.type === 'text' && e.text.includes('Gemini verified.')))
  const gemModelTurn = seenBodies.gemini[1].contents.find(c => c.role === 'model')
  assert.equal(gemModelTurn.parts[0].thoughtSignature, 'gem_sig_999')
  const gemToolTurn = seenBodies.gemini[1].contents.at(-1)
  assert.equal(gemToolTurn.parts[0].functionResponse.name, 'web_fetch')
})

/* ------------------------------------------- 4. Fallbacks, truncation, honesty */

test('Worker gracefully strips unsupported tools and clamps out-of-range max_tokens on HTTP 400', async t => {
  const cookie = await authCookie()
  const bodies = []
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body)
    bodies.push(body)
    if (body.tools) {
      return Response.json({ error: { message: 'This model does not support tools parameter' } }, { status: 400 })
    }
    if (body.max_tokens > 8192) {
      return Response.json({ error: { message: 'max_tokens exceeds maximum allowed value is 8192' } }, { status: 400 })
    }
    return sseResponse([
      { choices: [{ delta: { content: 'Fallback succeeded cleanly.' }, finish_reason: 'stop' }] },
      'data: [DONE]\n\n',
    ])
  })

  const res = await worker.fetch(new Request('https://lumen.example/api/chat', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'legacy-model',
      reply_profile: 'knowledge-v1',
      web_tools: true,
      max_tokens: 24576,
      messages: [{ role: 'user', content: 'hello' }],
    }),
  }), ENV)
  const events = parseSse(await res.text())
  assert.equal(bodies.length, 3)
  assert.ok(bodies[0].tools)
  assert.equal(bodies[1].tools, undefined)
  assert.equal(bodies[2].max_tokens, 8192)
  assert.ok(events.some(e => e.type === 'text' && e.text === 'Fallback succeeded cleanly.'))
})

test('Truncation emits output_limit while preserving content, and continuationWriter removes CJK/ellipsis overlap', async t => {
  const cookie = await authCookie()
  t.mock.method(globalThis, 'fetch', async () => sseResponse([
    { choices: [{ delta: { content: '第一部分推导已完成。接下来分析背压腔压力平衡。' }, finish_reason: 'length' }] },
    'data: [DONE]\n\n',
  ]))

  const res = await worker.fetch(new Request('https://lumen.example/api/chat', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'deepseek-v4-pro',
      reply_profile: 'knowledge-v1',
      messages: [{ role: 'user', content: '详细推导' }],
    }),
  }), ENV)
  const events = parseSse(await res.text())
  assert.ok(events.some(e => e.type === 'text' && e.text.includes('压力平衡')))
  assert.ok(events.some(e => e.type === 'error' && e.code === 'output_limit'))

  let combined = '第一部分推导已完成。接下来分析背压腔压力平衡。\n\n'
  const writer = continuationWriter(combined, chunk => { combined += chunk })
  writer.push('……背压腔压力平衡。')
  writer.push('\n\n第二部分讨论润滑摩擦损失。')
  writer.finish()
  assert.equal(combined, '第一部分推导已完成。接下来分析背压腔压力平衡。\n\n第二部分讨论润滑摩擦损失。')
})

test('When all search providers fail or return 429, executeLumenTool reports honest failure with zero fabricated sources', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('Rate limited', { status: 429 }))
  const ledger = new SourceLedger()
  const result = await executeLumenTool('web_search', { query: 'test outage query' }, { env: {}, ledger })
  assert.equal(result.ok, false)
  assert.equal(result.count, 0)
  assert.equal(ledger.list.length, 0)
  assert.match(result.resultText, /不可用|429|失败|无结果/)

  const ssrf = await executeLumenTool('web_fetch', { url: 'http://127.0.0.1:9000/secret' }, { env: {}, ledger })
  assert.equal(ssrf.ok, false)
  assert.match(ssrf.resultText, /禁止访问|安全限制|内网|本机/)
})

/* ------------------------------------ 5. Antigravity ACP + real web-mcp.mjs */

test('server/agy/web-mcp.mjs handles stdio MCP initialize, tools/list, and SSRF-safe tools/call', async () => {
  const mcpPath = join(repoRoot, 'server/agy/web-mcp.mjs')
  const child = spawn(process.execPath, [mcpPath], { stdio: ['pipe', 'pipe', 'pipe'] })
  const responses = new Map()
  let buf = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    buf += chunk
    let idx
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim()
      buf = buf.slice(idx + 1)
      if (!line) continue
      const msg = JSON.parse(line)
      if (msg.id && responses.has(msg.id)) {
        responses.get(msg.id)(msg)
        responses.delete(msg.id)
      }
    }
  })
  const rpc = (id, method, params = {}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('MCP timeout: ' + method)), 5000)
    responses.set(id, msg => { clearTimeout(timer); resolve(msg) })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })

  try {
    const init = await rpc(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    assert.equal(init.result.serverInfo.name, 'lumen-web')
    const list = await rpc(2, 'tools/list')
    const names = list.result.tools.map(tool => tool.name)
    assert.deepEqual(names, ['lumen_web_search', 'lumen_academic_search', 'lumen_web_fetch'])

    // Verify SSRF protection through MCP boundary
    const blocked = await rpc(3, 'tools/call', { name: 'lumen_web_fetch', arguments: { url: 'http://169.254.169.254/latest/meta-data/' } })
    assert.equal(blocked.result.isError, true)
    assert.match(blocked.result.content[0].text, /禁止访问|安全限制|保留地址/)
  } finally {
    child.kill()
  }
})

test('Antigravity ACP attaches lumen-web MCP when web_tools=true, replays research/sources in SQLite journal, and maps max_tokens to output_limit', async t => {
  const token = 'acp-test-secret-token-32-chars-minimum!!'
  const seenSessions = []
  const configs = [{ id: 'model', type: 'select', currentValue: 'gemini-3-pro', options: [{ name: 'Gemini 3 Pro', value: 'gemini-3-pro' }] }]
  let runNum = 0

  const runtime = agentRuntime(notice => {
    const sid = 'acp-sid-' + (++runNum)
    return {
      async call(method, params) {
        if (method === 'initialize') return { protocolVersion: 1 }
        if (method === 'session/new') {
          seenSessions.push(params)
          return {
            sessionId: sid,
            configOptions: configs,
            models: { availableModels: [{ modelId: 'gemini-3-pro-low' }, { modelId: 'gemini-3-pro-high' }] },
          }
        }
        if (method === 'session/prompt') {
          notice({
            sessionId: sid,
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'tc_1',
              title: 'lumen_web_search',
              rawInput: { query: 'scroll compressor back pressure' },
              status: 'in_progress',
            },
          })
          notice({
            sessionId: sid,
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'tc_1',
              title: 'lumen_web_search',
              status: 'completed',
              _meta: {
                lumen: {
                  label: '搜索「scroll compressor back pressure」找到 2 条结果',
                  sources: [{ id: 1, url: 'https://pmc.ncbi.nlm.nih.gov/articles/PMC999/', domain: 'pmc.ncbi.nlm.nih.gov', title: 'Scroll Study', status: 'fetched_full' }],
                },
              },
            },
          })
          notice({ sessionId: sid, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Synthesizing paper.' } } })
          notice({ sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '根据论文 [1]，背压腔设计核心在于力矩平衡。' } } })
          return { stopReason: runNum === 3 ? 'max_tokens' : 'end_turn' }
        }
        assert.fail('Unexpected ACP call: ' + method)
      },
      notify: () => {},
      close: () => {},
    }
  })

  const dir = await mkdtemp(join(tmpdir(), 'lumen-acp-research-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const instance = libraryServer({ path: join(dir, 'journal.db'), token, runtime, pageWaitMs: 20 })
  await new Promise(r => instance.server.listen(0, '127.0.0.1', r))
  t.after(() => instance.close())
  const origin = 'http://127.0.0.1:' + instance.server.address().port

  const env = {
    APP_ACCESS_TOKEN: 'acp-access-token',
    LUMEN_ACP_ORIGIN: 'https://acp-private.example',
    LUMEN_ACP_TOKEN: token,
  }
  const cookie = await authCookie(env)
  const http = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const u = new URL(url, 'https://lumen.example')
    if (u.hostname === 'acp-private.example') return http(origin + u.pathname + u.search, init)
    return worker.fetch(new Request(u, { ...init, headers: { ...init.headers, Cookie: cookie } }), env)
  })

  // Test explicit runtime selection via X-Lumen-Runtime: antigravity
  const client = new LumenClient('', { headers: () => ({ 'X-Lumen-Runtime': 'antigravity' }) })
  const health = await client.health()
  assert.equal(health.acpAvailable, true)
  const models = await client.models()
  assert.equal(client.supportsDurableRuns, true)
  assert.deepEqual(models[0].reasoningOptions, ['low', 'high'])

  const runId = crypto.randomUUID()
  const received = []
  await client.chat({
    lumen_run_id: runId,
    session_id: 'conv-acp-1',
    model: 'gemini-3-pro',
    web_tools: true,
    messages: [{ role: 'user', content: '查论文分析涡旋压缩机背压' }],
  }, event => received.push(event))

  // Session 1 was models(), session 2 was answer #1 with web_tools=true
  assert.equal(seenSessions[0].mcpServers.length, 0)
  assert.equal(seenSessions[1].mcpServers.length, 1)
  assert.equal(seenSessions[1].mcpServers[0].name, 'lumen-web')

  assert.ok(received.some(e => e.type === 'research' && e.phase === 'start'))
  assert.ok(received.some(e => e.type === 'research' && e.phase === 'done'))
  assert.ok(received.some(e => e.type === 'sources' && e.sources[0].url === 'https://pmc.ncbi.nlm.nih.gov/articles/PMC999/'))
  assert.ok(received.some(e => e.type === 'reasoning' && e.text.includes('Synthesizing')))
  assert.ok(received.some(e => e.type === 'text' && e.text.includes('力矩平衡')))

  // Replaying from SQLite journal must preserve research + sources + reasoning + text!
  const replayed = []
  await client.resumeRun(runId, event => replayed.push(event))
  assert.ok(replayed.some(e => e.type === 'research' && e.phase === 'done'))
  assert.ok(replayed.some(e => e.type === 'sources' && e.sources[0].status === 'fetched_full'))
  assert.ok(replayed.some(e => e.type === 'reasoning'))
  assert.ok(replayed.some(e => e.type === 'text'))

  // Session 3 returns stopReason === 'max_tokens' -> must surface output_limit error while keeping text & sources
  const truncatedRunId = crypto.randomUUID()
  const truncatedEvents = []
  await assert.rejects(
    client.chat({
      lumen_run_id: truncatedRunId,
      session_id: 'conv-acp-1',
      model: 'gemini-3-pro',
      web_tools: true,
      messages: [{ role: 'user', content: '请展开写非常长的推导' }],
    }, event => truncatedEvents.push(event)),
    { code: 'output_limit' },
  )
  assert.ok(truncatedEvents.some(e => e.type === 'text' && e.text.includes('力矩平衡')))
  assert.ok(truncatedEvents.some(e => e.type === 'sources'))
})
