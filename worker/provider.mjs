const goOrigin = 'https://opencode.ai'
export const goBaseUrl = `${goOrigin}/inference/go`

export function isOpenCodeGo(baseUrl) {
  const parsed = new URL(baseUrl)
  return parsed.origin === goOrigin && /^\/(?:zen\/go\/v1|inference\/go)(?:\/|$)/.test(parsed.pathname)
}

export function providerRoute(baseUrl, model, protocol) {
  if (!isOpenCodeGo(baseUrl)) return '/chat/completions'
  if (protocol === 'chat-completions') return '/chat/completions'
  if (protocol === 'responses') return '/responses'
  if (protocol === 'messages') return '/messages'
  const id = model.toLowerCase()
  if (/^(gpt-|grok-)/.test(id)) return '/responses'
  if (/^(claude-|minimax-|qwen)/.test(id)) return '/messages'
  return '/chat/completions'
}

export function providerReasoningParams(endpoint, effort, maxTokens) {
  if (typeof effort !== 'string' || !effort.trim()) return {}
  if (endpoint === '/responses') {
    return effort === 'on' ? {} : { reasoning: { effort } }
  }
  if (endpoint === '/messages') {
    if (effort === 'none') return { thinking: { type: 'disabled' } }
    if (effort === 'on') {
      return { thinking: { type: 'enabled', budget_tokens: Math.min(1024, maxTokens - 1) } }
    }
    return { output_config: { effort } }
  }
  if (effort === 'on') return { thinking: { type: 'enabled' } }
  return { reasoning_effort: effort }
}

export function providerModelsUrl(baseUrl) {
  return isOpenCodeGo(baseUrl) ? `${goBaseUrl}/v1/models` : `${baseUrl}/models`
}

export function providerChatUrl(baseUrl, endpoint) {
  if (!isOpenCodeGo(baseUrl)) return `${baseUrl}${endpoint}`
  const api = endpoint === '/messages' ? 'anthropic' : 'openai'
  return `${goBaseUrl}/${api}/v1${endpoint}`
}

export function providerSessionHeaders(baseUrl, sessionId) {
  if (!isOpenCodeGo(baseUrl)) return {}
  const id = typeof sessionId === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(sessionId)
    ? sessionId : crypto.randomUUID()
  return { 'x-opencode-session': `ses_${id}`, 'User-Agent': 'Lumen-PWA/1.0' }
}

export function parseProviderUsage(event, seen, endpoint) {
  const usage = event.response?.usage ?? event.message?.usage ?? event.usage
  if (!usage || typeof usage !== 'object') return seen
  const anthropic = endpoint === '/messages'
  const responses = endpoint === '/responses'

  const promptTokens = numeric(usage.prompt_tokens)
  const inputTokens = numeric(usage.input_tokens)
  const completionTokens = numeric(usage.completion_tokens)
  const outputTokens = numeric(usage.output_tokens)
  const totalTokens = numeric(usage.total_tokens)
  if (promptTokens === undefined && inputTokens === undefined && completionTokens === undefined
    && outputTokens === undefined && totalTokens === undefined) return seen

  const cacheReadField = numeric(usage.cache_read_input_tokens)
    ?? numeric(usage.prompt_tokens_details?.cached_tokens)
    ?? numeric(usage.input_tokens_details?.cached_tokens)
  const cacheWriteField = numeric(usage.cache_creation_input_tokens)
    ?? numeric(usage.cache_write_input_tokens)
  const reasoning = numeric(usage.completion_tokens_details?.reasoning_tokens)
    ?? numeric(usage.output_tokens_details?.reasoning_tokens)
    ?? numeric(usage.opencode?.tokens?.reasoning)

  // Anthropic reports uncached input separately from cache reads and writes, so
  // a logical input total has to add them. OpenAI already includes cached tokens
  // inside prompt_tokens; adding them again would double count.
  const inputTotal = anthropic
    ? (inputTokens === undefined ? undefined : inputTokens + (cacheReadField ?? 0) + (cacheWriteField ?? 0))
    : (promptTokens ?? inputTokens)
  const outputTotal = completionTokens ?? outputTokens

  return {
    input: inputTotal ?? seen?.input,
    output: outputTotal ?? seen?.output,
    total: totalTokens
      ?? (inputTotal !== undefined && outputTotal !== undefined ? inputTotal + outputTotal : seen?.total),
    cacheReadInput: cacheReadField ?? seen?.cacheReadInput,
    cacheWriteInput: cacheWriteField ?? seen?.cacheWriteInput,
    reasoningOutput: reasoning ?? seen?.reasoningOutput,
    source: anthropic ? 'messages.usage' : responses ? 'responses.usage' : 'chat-completions.usage',
    reported: true,
  }
}

const numeric = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined

export function usageEvent(usage) {
  if (!usage) return null
  const input = usage.input ?? 0
  const output = usage.output ?? 0
  return {
    type: 'usage',
    input,
    output,
    total: usage.total ?? input + output,
    // Extra fields are additive: an older client that only reads input/output/
    // total keeps working, a newer one can separate cache and reasoning tokens.
    ...typeof usage.cacheReadInput === 'number' ? { cacheReadInput: usage.cacheReadInput } : {},
    ...typeof usage.cacheWriteInput === 'number' ? { cacheWriteInput: usage.cacheWriteInput } : {},
    ...typeof usage.reasoningOutput === 'number' ? { reasoningOutput: usage.reasoningOutput } : {},
    ...usage.source ? { source: usage.source } : {},
  }
}
