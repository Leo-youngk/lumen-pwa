const goOrigin = 'https://opencode.ai'
export const goBaseUrl = `${goOrigin}/inference/go`

export function isOpenCodeGo(baseUrl) {
  const parsed = new URL(baseUrl)
  return parsed.origin === goOrigin && /^\/(?:zen\/go\/v1|inference\/go)(?:\/|$)/.test(parsed.pathname)
}

const protocolRoutes = new Map([
  ['chat-completions', '/chat/completions'],
  ['responses', '/responses'],
  ['messages', '/messages'],
  ['gemini', ':streamGenerateContent'],
])

export function providerProtocol(baseUrl, selected) {
  if (protocolRoutes.has(selected)) return selected
  const { hostname, pathname } = new URL(baseUrl)
  const path = pathname.replace(/\/+$/, '')
  if (/\/models\/[^/]+:(?:streamGenerateContent|generateContent)$/.test(path)) return 'gemini'
  if (path.endsWith('/chat/completions')) return 'chat-completions'
  if (path.endsWith('/responses')) return 'responses'
  if (path.endsWith('/messages')) return 'messages'
  if (hostname === 'generativelanguage.googleapis.com' && !/(?:^|\/)openai(?:\/|$)/.test(pathname)) return 'gemini'
  if (hostname === 'api.anthropic.com') return 'messages'
  if (hostname === 'api.openai.com') return 'responses'
}

export function providerBaseUrl(baseUrl, protocol) {
  const { origin, hostname, pathname } = new URL(baseUrl)
  let path = pathname.replace(/\/+$/, '')
    .replace(/\/models\/[^/]+:(?:streamGenerateContent|generateContent)$/, '')
    .replace(/\/(?:chat\/completions|responses|messages|models)$/, '')
  if (protocol === 'gemini' && hostname === 'generativelanguage.googleapis.com') path = path.replace(/\/openai$/, '')
  if (!path) {
    if (hostname === 'generativelanguage.googleapis.com') path = '/v1beta'
    if (hostname === 'api.openai.com' || hostname === 'api.anthropic.com') path = '/v1'
  }
  return origin + path
}

export function providerRoute(baseUrl, model, protocol, serviceProtocol) {
  const selected = providerProtocolsForRequest(baseUrl, protocol, serviceProtocol)
  if (selected) return protocolRoutes.get(selected)
  if (!isOpenCodeGo(baseUrl)) return '/chat/completions'
  const id = model.toLowerCase()
  if (/^(gpt-|grok-)/.test(id)) return '/responses'
  if (/^(claude-|minimax-|qwen)/.test(id)) return '/messages'
  if (id.startsWith('gemini-')) return ':streamGenerateContent'
  return '/chat/completions'
}

function providerProtocolsForRequest(baseUrl, modelProtocol, serviceProtocol) {
  if (protocolRoutes.has(serviceProtocol)) return serviceProtocol
  if (protocolRoutes.has(modelProtocol)) return modelProtocol
  return providerProtocol(baseUrl)
}

export function providerReasoningParams(endpoint, effort, maxTokens) {
  if (typeof effort !== 'string' || !effort.trim()) return {}
  if (endpoint === '/responses') {
    return effort === 'on' ? {} : { reasoning: { effort } }
  }
  if (endpoint === '/messages') {
    if (effort === 'none') return { thinking: { type: 'disabled' } }
    if (effort === 'on') {
      if (maxTokens <= 1024) return {}
      const budget = maxTokens <= 4096
        ? 1024
        : Math.min(12288, Math.max(2048, Math.floor(maxTokens * 0.4)))
      return { thinking: { type: 'enabled', budget_tokens: budget } }
    }
    return { output_config: { effort } }
  }
  if (effort === 'on') return { thinking: { type: 'enabled' } }
  return { reasoning_effort: effort }
}

export function geminiThinkingConfig(model, effort) {
  if (/^gemini-(?:3|4)(?:[.-]|$)/i.test(model) && ['minimal', 'low', 'medium', 'high'].includes(effort)) {
    return { thinkingLevel: effort.toUpperCase(), includeThoughts: true }
  }
  if (/^gemini-2\.5-flash/i.test(model) && effort === 'none') return { thinkingBudget: 0 }
}

export function providerModelsUrl(baseUrl, protocol) {
  return isOpenCodeGo(baseUrl) ? `${goBaseUrl}/v1/models` : `${providerBaseUrl(baseUrl, protocol)}/models`
}

export function providerChatUrl(baseUrl, endpoint, model) {
  const go = isOpenCodeGo(baseUrl)
  if (endpoint === ':streamGenerateContent') {
    const base = go ? `${goBaseUrl}/google/v1beta` : providerBaseUrl(baseUrl, 'gemini')
    const id = encodeURIComponent(model.replace(/^models\//, ''))
    return `${base}/models/${id}:streamGenerateContent?alt=sse`
  }
  if (!go) return `${providerBaseUrl(baseUrl)}${endpoint}`
  const api = endpoint === '/messages' ? 'anthropic' : 'openai'
  return `${goBaseUrl}/${api}/v1${endpoint}`
}

export function providerAuthHeaders(baseUrl, protocol, apiKey) {
  if (isOpenCodeGo(baseUrl)) return { Authorization: `Bearer ${apiKey}` }
  const { hostname } = new URL(baseUrl)
  if (protocol === 'gemini') return {
    'x-goog-api-key': apiKey,
    ...(hostname === 'generativelanguage.googleapis.com' ? {} : { Authorization: `Bearer ${apiKey}` }),
  }
  if (protocol === 'messages') return {
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
    ...(hostname === 'api.anthropic.com' ? {} : { Authorization: `Bearer ${apiKey}` }),
  }
  return { Authorization: `Bearer ${apiKey}` }
}

export function isDirectGemini(baseUrl) {
  return new URL(baseUrl).hostname === 'generativelanguage.googleapis.com'
}

export function isDirectOpenAi(baseUrl) {
  return new URL(baseUrl).hostname === 'api.openai.com'
}

export function providerSessionHeaders(baseUrl, sessionId) {
  if (!isOpenCodeGo(baseUrl)) return {}
  const id = typeof sessionId === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(sessionId)
    ? sessionId : crypto.randomUUID()
  return { 'x-opencode-session': `ses_${id}`, 'User-Agent': 'Lumen-PWA/1.0' }
}

export function parseProviderUsage(event, seen, endpoint) {
  if (endpoint === ':streamGenerateContent') {
    const usage = event.usageMetadata
    if (!usage || typeof usage !== 'object') return seen
    const input = numeric(usage.promptTokenCount)
    const reasoning = numeric(usage.thoughtsTokenCount)
    const answer = numeric(usage.candidatesTokenCount)
    const total = numeric(usage.totalTokenCount)
    if (input === undefined && answer === undefined && reasoning === undefined && total === undefined) return seen
    return {
      input: input ?? seen?.input,
      output: answer === undefined && reasoning === undefined ? seen?.output : (answer ?? 0) + (reasoning ?? 0),
      total: total ?? seen?.total,
      cacheReadInput: numeric(usage.cachedContentTokenCount) ?? seen?.cacheReadInput,
      reasoningOutput: reasoning ?? seen?.reasoningOutput,
      source: 'gemini.usage',
      reported: true,
    }
  }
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
  const { input, output } = usage
  const total = usage.total ?? (input !== undefined && output !== undefined ? input+output : undefined)
  return {
    type: 'usage',
    ...(input !== undefined ? {input} : {}),
    ...(output !== undefined ? {output} : {}),
    ...(total !== undefined ? {total} : {}),
    // Extra fields are additive: an older client that only reads input/output/
    // total keeps working, a newer one can separate cache and reasoning tokens.
    ...typeof usage.cacheReadInput === 'number' ? { cacheReadInput: usage.cacheReadInput } : {},
    ...typeof usage.cacheWriteInput === 'number' ? { cacheWriteInput: usage.cacheWriteInput } : {},
    ...typeof usage.reasoningOutput === 'number' ? { reasoningOutput: usage.reasoningOutput } : {},
    ...usage.source ? { source: usage.source } : {},
  }
}
