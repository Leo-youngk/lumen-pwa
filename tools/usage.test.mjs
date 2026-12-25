import assert from 'node:assert/strict'
import { test } from 'node:test'
import { test as _unused } from 'node:test'
import { parseProviderUsage, usageEvent } from '../worker/provider.mjs'

/**
 * Usage normalisation for the three protocols.
 *
 * The fixtures reproduce what each provider actually returns, so the test
 * catches the double-counting bug that appears when OpenAI-style
 * `prompt_tokens_details.cached_tokens` is added to `prompt_tokens`.
 */

// OpenAI chat-completions: prompt_tokens already contains cached tokens.
const openAiUsage = {
  prompt_tokens: 1000,
  completion_tokens: 200,
  total_tokens: 1200,
  prompt_tokens_details: { cached_tokens: 800 },
  completion_tokens_details: { reasoning_tokens: 50 },
}

// Anthropic messages: input_tokens excludes cache reads and writes.
const anthropicUsage = {
  input_tokens: 200,
  output_tokens: 300,
  cache_read_input_tokens: 800,
  cache_creation_input_tokens: 100,
}

// Responses API: same shape as OpenAI but nested under `response`.
const responsesUsage = {
  input_tokens: 500,
  output_tokens: 100,
  total_tokens: 600,
  input_tokens_details: { cached_tokens: 400 },
  output_tokens_details: { reasoning_tokens: 20 },
}

test('chat-completions usage does not double count cached prompt tokens', () => {
  const parsed = parseProviderUsage({ usage: openAiUsage }, null, '/chat/completions')
  assert.equal(parsed.input, 1000)
  assert.equal(parsed.output, 200)
  assert.equal(parsed.total, 1200)
  assert.equal(parsed.cacheReadInput, 800)
  assert.equal(parsed.reasoningOutput, 50)
  assert.equal(parsed.source, 'chat-completions.usage')
})

test('messages usage adds cache reads and writes into a logical input total', () => {
  const parsed = parseProviderUsage({ message: { usage: anthropicUsage } }, null, '/messages')
  assert.equal(parsed.input, 1100)
  assert.equal(parsed.output, 300)
  assert.equal(parsed.total, 1400)
  assert.equal(parsed.cacheReadInput, 800)
  assert.equal(parsed.cacheWriteInput, 100)
  assert.equal(parsed.source, 'messages.usage')
})

test('responses usage reads nested details and keeps the reported total', () => {
  const parsed = parseProviderUsage({ response: { usage: responsesUsage } }, null, '/responses')
  assert.equal(parsed.input, 500)
  assert.equal(parsed.output, 100)
  assert.equal(parsed.total, 600)
  assert.equal(parsed.cacheReadInput, 400)
  assert.equal(parsed.reasoningOutput, 20)
  assert.equal(parsed.source, 'responses.usage')
})

test('a later cumulative event replaces an earlier partial one', () => {
  const first = parseProviderUsage({ message: { usage: { input_tokens: 100, output_tokens: 10 } } }, null, '/messages')
  const second = parseProviderUsage({ message: { usage: { output_tokens: 250 } } }, first, '/messages')
  assert.equal(second.output, 250)
  assert.equal(second.input, 100)
})

test('an event without usage leaves the previous value untouched', () => {
  const seen = { input: 5, output: 6, total: 11 }
  assert.equal(parseProviderUsage({ delta: { content: 'hi' } }, seen, '/chat/completions'), seen)
})

test('unreported usage yields no event rather than a zero', () => {
  assert.equal(usageEvent(null), null)
  assert.equal(usageEvent(parseProviderUsage({ delta: {} }, null, '/chat/completions')), null)
})

test('usage events stay backward compatible and carry the extra fields', () => {
  const parsed = parseProviderUsage({ usage: openAiUsage }, null, '/chat/completions')
  const event = usageEvent(parsed)
  assert.equal(event.type, 'usage')
  assert.equal(event.input, 1000)
  assert.equal(event.output, 200)
  assert.equal(event.total, 1200)
  assert.equal(event.cacheReadInput, 800)
  assert.equal(event.reasoningOutput, 50)
  assert.equal(event.source, 'chat-completions.usage')
})

test('a protocol without a cache field simply omits it', () => {
  const parsed = parseProviderUsage({ usage: { prompt_tokens: 10, completion_tokens: 2 } }, null, '/chat/completions')
  const event = usageEvent(parsed)
  assert.equal('cacheReadInput' in event, false)
  assert.equal(event.input, 10)
})

test('total-only usage never fabricates prompt or output counts',()=>{
  const ev=usageEvent(parseProviderUsage({usage:{total_tokens:7}},null,'/chat/completions'))
  assert.equal(ev.total,7)
  assert.ok(!('input' in ev) && !('output' in ev))
  assert.deepEqual(usageEvent({input:2}),{type:'usage',input:2})
})
