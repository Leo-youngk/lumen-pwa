import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import worker from '../worker/index.mjs'
import { providerReasoningParams } from '../worker/provider.mjs'
import { continuationWriter } from '../src/lib/continuation.ts'
import { retryModel } from '../client/retry-model.js'

const compiled = await build({
  entryPoints: ['src/lib/api.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
})
const { LumenClient } = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'))
const env = { APP_ACCESS_TOKEN: 'chat-test-only', OPENCODE_GO_API_KEY: 'provider-test-only' }
const frame = data => 'data: ' + JSON.stringify(data) + '\n\n'

async function loginHeaders() {
  const response = await worker.fetch(new Request('https://test.local/api/auth', {
    method: 'POST',
    body: JSON.stringify({ token: env.APP_ACCESS_TOKEN }),
  }), env)
  return { Cookie: response.headers.get('set-cookie').split(';')[0] }
}

async function send(headers, payload, signal) {
  return worker.fetch(new Request('https://test.local/api/chat', {
    method: 'POST', headers, body: JSON.stringify(payload), signal,
  }), env)
}

const question = { model: 'deepseek-v4-pro', messages: [{ role: 'user', content: '测试' }] }
const chunks = source => new ReadableStream({
  start(controller) {
    const bytes = new TextEncoder().encode(source)
    for (let index = 0; index < bytes.length; index += 3) controller.enqueue(bytes.slice(index, index + 3))
    controller.close()
  },
})
const settle = async () => {
  for (let index = 0; index < 30; index++) await Promise.resolve()
}

test('client parses CRLF, multiline frames, fragmented UTF-8 and an unterminated last event', async t => {
  const source = '\uFEFF: ping\r\ndata: {"type":"text",\r\ndata: "text":"中文🙂"}\r\n\r\ndata: {"type":"done"}'
  t.mock.method(globalThis, 'fetch', async () => new Response(chunks(source)))
  const events = []
  await new LumenClient().chat(question, event => events.push(event))
  assert.deepEqual(events, [{ type: 'text', text: '中文🙂' }, { type: 'done' }])
})

test('client stops at done without waiting for EOF and cancels the reader', async t => {
  let canceled = false
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(frame({ type: 'done' }))) },
    cancel() { canceled = true },
  })
  t.mock.method(globalThis, 'fetch', async () => new Response(body))
  await new LumenClient().chat(question, () => {})
  assert.equal(canceled, true)
})

test('client reports malformed frames and keeps server error codes and usage', async t => {
  let source = 'data: {"type":"text","text":"partial"}\n\ndata: {broken}\n\n' + frame({ type: 'done' })
  t.mock.method(globalThis, 'fetch', async () => new Response(source))
  await assert.rejects(new LumenClient().chat(question, () => {}), /格式异常/)
  source = frame({ type: 'usage', input: 10, output: 2, total: 12 })
    + frame({ type: 'error', error: 'output stopped', code: 'output_limit' }) + frame({ type: 'done' })
  const events = []
  await assert.rejects(new LumenClient().chat(question, event => events.push(event)), { code: 'output_limit' })
  assert.equal(events[0].total, 12)
  source = frame({ type: 'text', text: 'partial' })
  await assert.rejects(new LumenClient().chat(question, () => {}), /未完整返回/)
})

test('model catalog honors recommended protocol and filters duplicate and invalid IDs', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [
    { id: 'multi', api: { responses: {}, 'chat-completions': {} }, recommended_api: 'responses',
      capabilities: { reasoning: { supported: true, effort: ['heavy', 'high'] } } },
    { id: 'multi' }, { id: 123 }, { id: 'embedding', type: 'embedding' },
  ] }))
  const models = await new LumenClient().models()
  assert.equal(models.length, 1)
  assert.equal(models[0].protocol, 'responses')
  assert.deepEqual(models[0].reasoningOptions, ['heavy', 'high'])
  assert.deepEqual(providerReasoningParams('/responses', 'heavy', 4096), { reasoning: { effort: 'heavy' } })
})

test('Worker accepts multiline and CRLF upstream events without losing the final chunk', async t => {
  const headers = await loginHeaders()
  t.mock.method(globalThis, 'fetch', async () => new Response(chunks(
    '\uFEFFdata: {"choices":[\r\ndata: {"delta":{"content":"中文🙂"}}]}\r\n\r\ndata: [DONE]',
  )))
  const response = await send(headers, question)
  const body = await response.text()
  assert.match(body, /中文🙂/)
  assert.doesNotMatch(body, /"type":"error"/)
})

test('Worker rejects malformed JSON objects before calling a provider', async () => {
  const headers = await loginHeaders()
  for (const value of [null, [], 1]) {
    const auth = await worker.fetch(new Request('https://test.local/api/auth', {
      method: 'POST', body: JSON.stringify(value),
    }), env)
    assert.equal(auth.status, 400)
    assert.equal((await send(headers, value)).status, 400)
  }
})

test('Worker reports filtered and tool-call endings as incomplete answers', async t => {
  const headers = await loginHeaders()
  let ending = 'content_filter'
  t.mock.method(globalThis, 'fetch', async () => new Response(
    frame({ choices: [{ delta: { content: 'partial' }, finish_reason: ending }], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } }) + 'data: [DONE]\n\n',
  ))
  for (const reason of ['content_filter', 'tool_calls']) {
    ending = reason
    const body = await (await send(headers, question)).text()
    assert.match(body, /"type":"error"/)
    assert.match(body, /"total":13/)
  }
})

test('Messages API tool pauses and context exhaustion are not saved as completed replies', async t => {
  const headers = await loginHeaders()
  let ending
  t.mock.method(globalThis, 'fetch', async () => new Response(
    frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'partial' } })
      + frame({ type: 'message_delta', delta: { stop_reason: ending } })
      + frame({ type: 'message_stop' }),
  ))
  for (const reason of ['tool_use', 'pause_turn', 'model_context_window_exceeded']) {
    ending = reason
    const body = await (await send(headers, { ...question, provider_protocol: 'messages' })).text()
    assert.match(body, /"type":"error"/)
    if (reason === 'model_context_window_exceeded') assert.match(body, /"code":"output_limit"/)
  }
})

test('Worker propagates cancellation before upstream response headers arrive', async t => {
  const headers = await loginHeaders()
  const connected = Promise.withResolvers()
  const interrupted = Promise.withResolvers()
  let upstreamSignal
  t.mock.method(globalThis, 'fetch', (_url, options) => {
    upstreamSignal = options.signal
    options.signal.addEventListener('abort', () => interrupted.reject(options.signal.reason), { once: true })
    connected.resolve()
    return interrupted.promise
  })
  const abort = new AbortController()
  const pending = send(headers, question, abort.signal)
  await connected.promise
  const body = assert.rejects((await pending).text(), { name: 'AbortError' })
  abort.abort()
  assert.equal(upstreamSignal.aborted, true)
  await body
})

test('Worker connection timeout covers a provider that never sends headers', async t => {
  const headers = await loginHeaders()
  const connected = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
    connected.resolve()
  }))
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const body = (await send(headers, question)).text()
  await connected.promise
  t.mock.timers.tick(150_000)
  assert.match(await body, /"code":"upstream_timeout","status":504/)
})

test('Worker sends keepalives before model headers and allows a long gap between chunks', async t => {
  const headers = await loginHeaders()
  const pending = Promise.withResolvers()
  let source
  t.mock.method(globalThis, 'fetch', () => pending.promise)
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() })
  const response = await send(headers, { ...question, system: 'This request includes a book.' })
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const next = async () => decoder.decode((await reader.read()).value)
  assert.match(await next(), /^: connected/)
  async function wait() {
    for (let index = 0; index < 6; index++) {
      const ping = next()
      await settle()
      t.mock.timers.tick(12_000)
      assert.match(await ping, /^: keepalive/)
    }
  }
  await wait()
  const encoder = new TextEncoder()
  pending.resolve(new Response(new ReadableStream({
    start(controller) {
      source = controller
      controller.enqueue(encoder.encode(frame({ choices: [{ delta: { content: 'First part' } }] })))
    },
  })))
  assert.match(await next(), /First part/)
  await wait()
  source.enqueue(encoder.encode(frame({ choices: [{ delta: { content: 'End' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n'))
  source.close()
  assert.match(await next(), /"text":"End"/)
  assert.match(await next(), /"type":"done"/)
})

test('rate limits retain the upstream retry delay', async t => {
  const headers = await loginHeaders()
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'too many requests' }, {
    status: 429, headers: { 'Retry-After': '30' },
  }))
  const response = await send(headers, question)
  const body = await response.text()
  assert.match(body, /"code":"rate_limit","status":429,"retryAfterMs":30000/)
  t.mock.method(globalThis, 'fetch', async () => new Response(body))
  await assert.rejects(new LumenClient().chat(question, () => {}), { status: 429, code: 'rate_limit', retryAfterMs: 30_000 })
})

test('a continuation appends new text and removes a repeated tail across deltas', () => {
  const end = '这一段已经完整生成。'
  let answer = '章节一。' + end
  const append = continuationWriter(answer, text => { answer += text })
  append.push('这一段已经')
  append.push('完整生成。')
  append.push('\n\n## 第二章')
  append.finish()
  assert.equal(answer, '章节一。' + end + '\n\n## 第二章')
})

test('transient failures retry once and a stopped request never restarts', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let calls = 0
  const controller = new AbortController()
  const task = async () => {
    if (++calls === 1) throw Object.assign(new Error('temporary'), { code: 'upstream_interrupted' })
    return 'finished'
  }
  const pending = retryModel(task, controller.signal)
  await settle()
  t.mock.timers.tick(650)
  assert.equal(await pending, 'finished')
  calls = 0
  const aborted = assert.rejects(retryModel(task, controller.signal), { name: 'AbortError' })
  await settle()
  controller.abort()
  await aborted
  t.mock.timers.tick(650)
  assert.equal(calls, 1)
})

test('canceling a downstream reader aborts a quiet upstream stream', async t => {
  const headers = await loginHeaders()
  let source
  let upstreamSignal
  t.mock.method(globalThis, 'fetch', (_url, options) => {
    upstreamSignal = options.signal
    return new Response(new ReadableStream({
      start(controller) {
        source = controller
        controller.enqueue(new TextEncoder().encode(frame({ choices: [{ delta: { content: 'partial' } }] })))
      },
    }))
  })
  t.after(() => { try { source.error(new Error('test cleanup')) } catch {} })
  const reader = (await send(headers, question)).body.getReader()
  await reader.read()
  await reader.read()
  await reader.cancel()
  await settle()
  assert.equal(upstreamSignal.aborted, true)
})

test('heartbeat comments do not extend the content idle timeout forever', async t => {
  const headers = await loginHeaders()
  let source
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) {
      source = controller
      controller.enqueue(new TextEncoder().encode(frame({ choices: [{ delta: { content: 'partial' } }] })))
    },
  })))
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const body = (await send(headers, question)).text()
  await settle()
  t.mock.timers.tick(90_000)
  source.enqueue(new TextEncoder().encode(': ping\n\n'))
  await settle()
  t.mock.timers.tick(31_000)
  assert.match(await body, /"code":"upstream_timeout"/)
})

test('deployment enables real incoming Request.signal cancellation', async () => {
  const config = await readFile('wrangler.example.jsonc', 'utf8')
  assert.match(config, /"enable_request_signal"/)
})

test('native Gemini discovers paginated chat models and streams text, thoughts, and usage', async t => {
  const headers = {
    ...await loginHeaders(), 'X-Api-Key': 'gemini-fixture',
    'X-Api-Base': 'https://generativelanguage.googleapis.com/v1beta',
  }
  let catalogRequests = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers['x-goog-api-key'], 'gemini-fixture')
    assert.equal(options.headers.Authorization, undefined)
    const parsed = new URL(url)
    assert.equal(parsed.searchParams.has('key'), false)
    if (options.method !== 'POST') {
      assert.equal(parsed.pathname, '/v1beta/models')
      catalogRequests++
      if (!parsed.searchParams.has('pageToken')) return Response.json({
        models: [{ name: 'models/embedding', supportedGenerationMethods: ['embedContent'] }],
        nextPageToken: 'next',
      })
      assert.equal(parsed.searchParams.get('pageToken'), 'next')
      return Response.json({ models: [{
        name: 'models/gemini-fixture', displayName: 'Gemini fixture',
        supportedGenerationMethods: ['generateContent'], inputTokenLimit: 1000, outputTokenLimit: 250,
      }] })
    }
    assert.equal(parsed.pathname, '/v1beta/models/gemini-fixture:streamGenerateContent')
    assert.equal(parsed.searchParams.get('alt'), 'sse')
    const body = JSON.parse(options.body)
    assert.equal(body.systemInstruction.parts[0].text, '系统指令')
    assert.deepEqual(body.contents.map(item => item.role), ['user', 'model', 'user'])
    assert.equal(body.generationConfig.maxOutputTokens, 96)
    return new Response(chunks(
      frame({ candidates: [{ index: 0, content: { parts: [{ text: '思考', thought: true }, { text: '正' }] } }] })
      + frame({ candidates: [{ index: 0, content: { parts: [{ text: '文' }] }, finishReason: 'STOP' }] })
      + frame({ usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 2, thoughtsTokenCount: 4, cachedContentTokenCount: 8, totalTokenCount: 56 } }),
    ), { headers: { 'content-type': 'text/event-stream' } })
  })
  const models = await worker.fetch(new Request('https://test.local/api/models', { headers }), env)
  assert.equal(models.status, 200)
  assert.deepEqual((await models.json()).data, [{
    id: 'gemini-fixture', name: 'Gemini fixture', type: 'chat', recommended_api: 'gemini',
    limit: { input: 1000, context: 1250, output: 250 },
  }])
  assert.equal(catalogRequests, 2)
  const response = await send(headers, {
    model: 'models/gemini-fixture', system: '系统指令', max_tokens: 96, messages: [
      ...question.messages, { role: 'assistant', content: '上一轮正文' }, { role: 'user', content: '继续' },
    ],
  })
  const body = await response.text()
  assert.match(response.headers.get('X-Lumen-Request-Id'), /^[\da-f-]{36}$/)
  assert.match(body, /"type":"reasoning","text":"思考"/)
  assert.match(body, /"type":"text","text":"正"/)
  assert.match(body, /"type":"text","text":"文"/)
  assert.match(body, /"input":50,"output":6,"total":56,"cacheReadInput":8/)
  assert.doesNotMatch(body, /"type":"error"/)
})

test('Gemini safety and exhausted output have distinct outcomes, with partial text retained', async t => {
  const headers = { ...await loginHeaders(), 'X-Api-Protocol': 'gemini' }
  let reason = 'SAFETY'
  t.mock.method(globalThis, 'fetch', async () => new Response(
    frame({ candidates: [{ content: { parts: [{ text: 'partial' }] }, finishReason: reason }] }),
  ))
  for (const [ending, code] of [['SAFETY', 'content_filter'], ['MAX_TOKENS', 'output_limit']]) {
    reason = ending
    const result = await (await send(headers, { ...question, model: 'gemini-4-argon' })).text()
    assert.match(result, /"type":"text","text":"partial"/)
    assert.match(result, new RegExp('"code":"' + code + '"'))
  }
})

test('explicit service protocol wins over a stale model hint, and Responses recovers a missing delta', async t => {
  const headers = { ...await loginHeaders(), 'X-Api-Key': 'gateway-fixture',
    'X-Api-Base': 'https://gateway.example/v1/responses', 'X-Api-Protocol': 'responses' }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://gateway.example/v1/responses')
    assert.equal(options.headers.Authorization, 'Bearer gateway-fixture')
    assert.deepEqual(JSON.parse(options.body).input, question.messages)
    return new Response(frame({ type: 'response.completed', response: {
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }],
      usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
    } }))
  })
  const result = await (await send(headers, { ...question, provider_protocol: 'chat-completions' })).text()
  assert.match(result, /"type":"text","text":"OK"/)
  assert.doesNotMatch(result, /"type":"error"/)
})

test('direct Anthropic uses its key and version headers and accepts a complete JSON reply', async t => {
  const headers = { ...await loginHeaders(), 'X-Api-Key': 'anthropic-fixture', 'X-Api-Base': 'https://api.anthropic.com' }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.anthropic.com/v1/messages')
    assert.equal(options.headers['x-api-key'], 'anthropic-fixture')
    assert.match(options.headers['anthropic-version'], /^\d{4}-\d{2}-\d{2}$/)
    assert.equal(options.headers.Authorization, undefined)
    assert.equal(JSON.parse(options.body).max_tokens, 4096)
    return Response.json({ type: 'message', stop_reason: 'end_turn', content: [{ type: 'text', text: 'OK' }] })
  })
  const result = await (await send(headers, question)).text()
  assert.match(result, /"type":"text","text":"OK"/)
  assert.doesNotMatch(result, /"type":"error"/)
})

test('rejected compatibility parameters are repaired before a generation begins', async t => {
  const headers = { ...await loginHeaders(), 'X-Api-Key': 'gateway-fixture', 'X-Api-Base': 'https://gateway.example/v1' }
  const bodies = []
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body)
    bodies.push(body)
    if (body.stream_options) return Response.json({ error: { param: 'stream_options', message: 'Unsupported parameter' } }, { status: 400 })
    if (body.max_tokens) return Response.json({ error: { message: 'Unsupported parameter max_tokens. Use max_completion_tokens instead.' } }, { status: 400 })
    if (body.max_completion_tokens > 8192) return Response.json({ error: { message: 'max_completion_tokens must be <= 8192.' } }, { status: 400 })
    return Response.json({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] })
  })
  const result = await (await send(headers, { ...question, max_tokens: 130_000 })).text()
  assert.equal(bodies.length, 4)
  assert.equal(bodies.at(-1).max_completion_tokens, 8192)
  assert.match(result, /"type":"text","text":"OK"/)
  assert.doesNotMatch(result, /"type":"error"/)
})

test('SSE overloads are retryable and correlated with the Worker request', async t => {
  const headers = await loginHeaders()
  const upstream = () => new Response(frame({ error: { type: 'ServiceUnavailable', message: 'temporary' } }))
  t.mock.method(globalThis, 'fetch', upstream)
  const response = await send(headers, question)
  const correlation = response.headers.get('X-Lumen-Request-Id')
  t.mock.method(globalThis, 'fetch', async () => response)
  await assert.rejects(new LumenClient().chat(question, () => {}), {
    code: 'upstream_unavailable', status: 503, requestId: correlation,
  })
})

test('short overloads back off twice, while a started reply is never restarted', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const controller = new AbortController()
  let calls = 0
  const task = async () => {
    if (++calls <= 2) throw Object.assign(new Error('busy'), { code: 'upstream_unavailable' })
    return 'done'
  }
  const pending = retryModel(task, controller.signal)
  await settle()
  t.mock.timers.tick(650)
  await settle()
  t.mock.timers.tick(1300)
  assert.equal(await pending, 'done')
  assert.equal(calls, 3)
  calls = 0
  await assert.rejects(retryModel(task, controller.signal, { canRetry: () => false }), { code: 'upstream_unavailable' })
  assert.equal(calls, 1)
})

test('native Gemini keeps the provider catalog order', async t => {
  const headers = {
    ...await loginHeaders(), 'X-Api-Key': 'gemini-fixture', 'X-Api-Protocol': 'gemini',
    'X-Api-Base': 'https://generativelanguage.googleapis.com/v1beta/openai',
  }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100')
    assert.equal(options.headers['x-goog-api-key'], 'gemini-fixture')
    return Response.json({ models: [
      'gemini-2.5-flash', 'gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.5-flash-lite',
    ].map(id => ({ name: 'models/' + id, supportedGenerationMethods: ['generateContent'] })) })
  })
  const result = await worker.fetch(new Request('https://test.local/api/models', { headers }), env)
  assert.deepEqual((await result.json()).data.map(model => model.id), [
    'gemini-2.5-flash', 'gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.5-flash-lite',
  ])
})

test('a native Gemini eligibility 404 asks the user to choose another model', async t => {
  const headers = {
    ...await loginHeaders(), 'X-Api-Key': 'gemini-fixture', 'X-Api-Protocol': 'gemini',
    'X-Api-Base': 'https://generativelanguage.googleapis.com/v1beta/openai',
  }
  const upstream = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse')
    return Response.json({ error: { code: 404, status: 'NOT_FOUND',
      message: 'This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.8-flash for the latest features.' } },
    { status: 404 })
  })
  const response = await send(headers, { ...question, model: 'gemini-2.5-flash' })
  t.mock.method(globalThis, 'fetch', async () => response)
  await assert.rejects(new LumenClient().chat(question, () => {}), {
    status: 404, code: 'provider_model_unavailable', message: /选择其他 Gemini 模型/,
  })
  assert.equal(upstream.mock.callCount(), 1)
})


test('a chat without an explicit model never reaches the provider', async t => {
  const headers = await loginHeaders()
  const upstream = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected inference') })
  const response = await send(headers, { messages: question.messages })
  assert.equal(response.status, 400)
  assert.equal((await response.json()).code, 'model_required')
  assert.equal(upstream.mock.callCount(), 0)
})

test('Worker merges IUI prompt across all four protocols without overwriting EPUB system and omits on text-only', async t => {
  const login = await loginHeaders()
  const captured = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    captured.push({ url: String(url), body: JSON.parse(options.body) })
    const body = url.includes(':streamGenerateContent')
      ? frame({ candidates: [{ index: 0, content: { parts: [{ text: 'OK' }] }, finishReason: 'STOP' }] })
      : url.endsWith('/responses')
        ? frame({ type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }] } })
        : url.endsWith('/messages')
          ? frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'OK' } }) + frame({ type: 'message_stop' })
          : frame({ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n'
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
  })

  const epub = 'EPUB_BOOK_SYSTEM_MARKER'
  await (await send(login, { ...question, provider_protocol: 'chat-completions', system: epub, generative_ui_mode: 'auto' })).text()
  await (await send(login, { ...question, provider_protocol: 'responses', system: epub, generative_ui_mode: 'visual-first' })).text()
  await (await send(login, { ...question, provider_protocol: 'messages', system: epub, generative_ui_mode: 'auto' })).text()
  await (await send(login, { ...question, model: 'gemini-3.8-flash', provider_protocol: 'gemini', system: epub, generative_ui_mode: 'auto' })).text()
  await (await send(login, { ...question, provider_protocol: 'chat-completions', system: epub, generative_ui_mode: 'text-only' })).text()
  await (await send(login, { ...question, provider_protocol: 'chat-completions' })).text()

  const chatSys = captured[0].body.messages[0].content
  assert.ok(chatSys.startsWith(epub))
  assert.match(chatSys, /意图路由（auto）/)

  const respSys = captured[1].body.instructions
  assert.ok(respSys.startsWith(epub))
  assert.match(respSys, /意图路由（visual-first）/)

  const msgSys = captured[2].body.system
  assert.ok(msgSys.startsWith(epub))
  assert.match(msgSys, /```iui/)

  const gemSys = captured[3].body.systemInstruction.parts[0].text
  assert.ok(gemSys.startsWith(epub))
  assert.match(gemSys, /意图路由（auto）/)

  assert.equal(captured[4].body.messages[0].content, epub)
  assert.equal(captured[5].body.messages[0].role, 'user')
})
