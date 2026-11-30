const goOrigin = 'https://opencode.ai'
export const goBaseUrl = `${goOrigin}/inference/go`

/* Gemini's native API is not an OpenAI-compatible surface: the path carries the
   model, the key travels in `x-goog-api-key`, and streaming uses
   `:streamGenerateContent?alt=sse`. It is kept here next to the Go rules so a
   base URL alone decides the protocol. */
export const geminiOrigin = 'https://generativelanguage.googleapis.com'
export const geminiBaseUrl = `${geminiOrigin}/v1beta`

export function isOpenCodeGo(baseUrl) {
  try {
    const parsed = new URL(baseUrl)
    return parsed.origin === goOrigin && /^\/(?:zen\/go\/v1|inference\/go)(?:\/|$)/.test(parsed.pathname)
  } catch {
    return false
  }
}

export function isGeminiNative(baseUrl) {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase()
    return host === 'generativelanguage.googleapis.com'
  } catch {
    return false
  }
}

/** Accept a bare host, `/v1beta`, or a pasted model path; return the API root. */
export function geminiApiRoot(baseUrl) {
  let parsed
  try {
    parsed = new URL(baseUrl)
  } catch {
    return geminiBaseUrl
  }
  const path = parsed.pathname.replace(/\/+$/, '')
  const versioned = path.match(/^(.*?\/v\d+(?:beta)?\d*)(?:\/models(?:\/.*)?)?$/i)
  return `${parsed.origin}${versioned ? versioned[1] : `${path}/v1beta`}`
}

export function providerRoute(baseUrl, model, protocol) {
  if (isGeminiNative(baseUrl)) return '/gemini'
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
  // Gemini carries thinking settings inside `generationConfig`, see
  // `geminiThinkingConfig`; the request builder inserts them there.
  if (endpoint === '/gemini') return {}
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

const GEMINI_THINKING_BUDGETS = {
  minimal: 512,
  low: 1024,
  medium: 4096,
  high: 8192,
  xhigh: 16384,
  max: 24576,
  ultra: 32768,
  on: -1,
}

/**
 * Gemini exposes thinking as a token budget (`thinkingBudget`), where 0 turns
 * it off and -1 lets the model decide. Gemini 2.5 Pro rejects 0, so `none`
 * there means "leave the field out" rather than an invalid request.
 */
export function geminiThinkingConfig(effort, model = '') {
  if (typeof effort !== 'string' || !effort.trim()) return {}
  if (effort === 'none') {
    if (/-pro\b/i.test(model)) return {}
    return { thinkingConfig: { thinkingBudget: 0 } }
  }
  const budget = GEMINI_THINKING_BUDGETS[effort] ?? (/^\d+$/.test(effort) ? Number(effort) : -1)
  return { thinkingConfig: { includeThoughts: true, thinkingBudget: budget } }
}

/** Text and thought parts for one streamed Gemini event. */
export function geminiParts(event) {
  const parts = event?.candidates?.[0]?.content?.parts
  if (!Array.isArray(parts)) return { text: '', reasoning: '' }
  let text = ''
  let reasoning = ''
  for (const part of parts) {
    if (!part || typeof part.text !== 'string' || !part.text) continue
    if (part.thought) reasoning += part.text
    else text += part.text
  }
  return { text, reasoning }
}

/** Reshape Gemini's `models` catalog into the OpenAI-shaped list the client reads. */
export function normalizeGeminiModels(body) {
  const list = Array.isArray(body?.models) ? body.models : []
  const models = []
  for (const entry of list) {
    const raw = typeof entry?.name === 'string' ? entry.name.replace(/^models\//, '') : ''
    if (!raw) continue
    const methods = Array.isArray(entry.supportedGenerationMethods) ? entry.supportedGenerationMethods : []
    if (methods.length && !methods.includes('generateContent')) continue
    if (/embedding|aqa|imagen|tts/i.test(raw)) continue
    models.push({
      id: raw,
      name: entry.displayName || raw,
      family: 'Gemini',
      type: 'chat',
      context_length: Number.isSafeInteger(entry.inputTokenLimit) ? entry.inputTokenLimit : undefined,
      max_output_tokens: Number.isSafeInteger(entry.outputTokenLimit) ? entry.outputTokenLimit : undefined,
      capabilities: entry.thinking
        ? { reasoning: { supported: true, toggle: true, effort: ['low', 'medium', 'high'] } }
        : undefined,
    })
  }
  return models
}

export function providerAuthHeaders(baseUrl, apiKey) {
  if (isGeminiNative(baseUrl)) return { 'x-goog-api-key': apiKey }
  return { Authorization: `Bearer ${apiKey}` }
}

export function providerModelsUrl(baseUrl) {
  if (isGeminiNative(baseUrl)) return `${geminiApiRoot(baseUrl)}/models?pageSize=1000`
  return isOpenCodeGo(baseUrl) ? `${goBaseUrl}/v1/models` : `${baseUrl}/models`
}

export function providerChatUrl(baseUrl, endpoint, model = '') {
  if (endpoint === '/gemini') {
    return `${geminiApiRoot(baseUrl)}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`
  }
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

export function parseProviderUsage(event, seen) {
  const usage = event.response?.usage ?? event.message?.usage ?? event.usage ?? event.usageMetadata
  if (!usage || typeof usage !== 'object') return seen
  // Gemini reports `promptTokenCount` / `candidatesTokenCount`; its prompt count
  // already includes cached tokens, so nothing is added on top.
  if ('promptTokenCount' in usage || 'candidatesTokenCount' in usage || 'totalTokenCount' in usage) {
    const input = numeric(usage.promptTokenCount)
    const output = numeric(usage.candidatesTokenCount)
    const total = numeric(usage.totalTokenCount)
    if (input === undefined && output === undefined && total === undefined) return seen
    return {
      input: input ?? seen?.input,
      output: output ?? seen?.output,
      total: total ?? seen?.total,
    }
  }
  const input = numeric(usage.input_tokens ?? usage.prompt_tokens)
  const output = numeric(usage.output_tokens ?? usage.completion_tokens)
  const total = numeric(usage.total_tokens)
  if (input === undefined && output === undefined && total === undefined) return seen
  const cached = (numeric(usage.cache_read_input_tokens) ?? 0) + (numeric(usage.cache_creation_input_tokens) ?? 0)
  return {
    input: input === undefined ? seen?.input : input + cached,
    output: output ?? seen?.output,
    total: total ?? seen?.total,
  }
}

const numeric = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined

export function usageEvent(usage) {
  if (!usage) return null
  const input = usage.input ?? 0
  const output = usage.output ?? 0
  return { type: 'usage', input, output, total: usage.total ?? input + output }
}
