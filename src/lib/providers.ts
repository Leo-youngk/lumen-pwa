import type { ProviderId } from './store'

/**
 * Built-in model services.
 *
 * `baseUrl` is what the client sends as `X-Api-Base`; the Worker decides the
 * protocol from it, so the Gemini native URL must be this exact host. An empty
 * Go base means "use the server default" and keeps existing setups working.
 */
export interface ProviderPreset {
  id: ProviderId
  label: string
  detail: string
  baseUrl: string
  /** Shown inside the key field, so the right kind of key is obvious. */
  keyHint: string
  keyHelp: string
}

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'
export const OPENCODE_GO_BASE_URL = 'https://opencode.ai/inference/go'

export const PROVIDERS: ProviderPreset[] = [
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    detail: '内置 · opencode.ai/inference/go',
    baseUrl: '',
    keyHint: 'oc_sk_…',
    keyHelp: 'Key 从 OpenCode Console 的个人 API Keys 复制，需属于已订阅 Go 的工作区。',
  },
  {
    id: 'gemini',
    label: 'Gemini 原生',
    detail: '内置 · generativelanguage.googleapis.com',
    baseUrl: GEMINI_BASE_URL,
    keyHint: 'AIza…',
    keyHelp: 'Key 从 Google AI Studio 的 API keys 页面创建，走 generateContent 原生流式接口。',
  },
  {
    id: 'custom',
    label: '自定义接口',
    detail: 'OpenAI / Anthropic 兼容地址',
    baseUrl: '',
    keyHint: 'sk-…',
    keyHelp: '填写服务的 Base URL，例如 https://api.openai.com/v1。',
  },
]

export function providerPreset(id: ProviderId): ProviderPreset {
  return PROVIDERS.find(item => item.id === id) ?? PROVIDERS[0]!
}

export function providerLabel(id: ProviderId): string {
  return providerPreset(id).label
}

/** Which built-in service a stored base URL belongs to (`custom` otherwise). */
export function providerOfBase(baseUrl: string): ProviderId {
  const value = baseUrl.trim().replace(/\/+$/, '')
  if (!value) return 'opencode-go'
  if (/generativelanguage\.googleapis\.com/i.test(value)) return 'gemini'
  if (/^https:\/\/opencode\.ai\/(?:inference\/go|zen\/go\/v1)/i.test(value)) return 'opencode-go'
  return 'custom'
}
