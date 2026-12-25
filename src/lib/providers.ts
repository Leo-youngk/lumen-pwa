import { modelProtocols, type ModelOption, type ModelProtocol } from './api'

export type ProviderProtocol = 'auto' | ModelProtocol

export const providerChoices: Record<ProviderProtocol, { label: string; base: string }> = {
  auto: { label: '自动识别', base: '' },
  'chat-completions': { label: 'OpenAI 兼容 Chat Completions', base: 'https://api.openai.com/v1' },
  responses: { label: 'OpenAI Responses', base: 'https://api.openai.com/v1' },
  messages: { label: 'Anthropic Messages', base: 'https://api.anthropic.com/v1' },
  gemini: { label: 'Gemini 原生', base: 'https://generativelanguage.googleapis.com/v1beta' },
}

export function providerEndpoint(base: string, protocol: ProviderProtocol = 'auto'): string {
  return base.trim() || providerChoices[protocol].base
}

export function manualModelOption(id: string, protocol: ProviderProtocol): ModelOption {
  return { id, name: id, family: '手动配置', reasoningOptions: [], protocol: protocol === 'auto' ? undefined : protocol }
}

/**
 * Provider profiles.
 *
 * The old build stored one base URL and one key inside `settings`. Those two
 * fields stay untouched as a compatibility contract (see `lib/store.ts`), but
 * they now describe only the *default* profile. Additional profiles live in
 * their own key so an old build can still read and write the original pair.
 */

export const PROVIDER_KEYS = {
  profiles: 'lumen.providers.v1',
  active: 'lumen.provider.active.v1',
} as const

export interface ProviderProfile {
  id: string
  name: string
  /** Empty string means the built-in OpenCode Go endpoint. */
  baseUrl: string
  apiKey: string
  protocol?: ProviderProtocol
  modelId?: string
  kind: 'opencode-go' | 'custom' | 'antigravity-acp'
  updatedAt: number
  enabled: boolean
  /** Result of the last real model-list probe; never invented. */
  probe?: {
    ok: boolean
    at: number
    message: string
    modelCount: number
  }
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Quota exhaustion must not break settings editing.
  }
}

export function newProviderId(): string {
  return crypto.randomUUID()
}

export function isProviderProfile(value: unknown): value is ProviderProfile {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return typeof item.id === 'string'
    && typeof item.name === 'string'
    && typeof item.baseUrl === 'string'
    && typeof item.apiKey === 'string'
    && (item.kind === 'opencode-go' || item.kind === 'custom' || item.kind === 'antigravity-acp')
}

export function loadProviders(): ProviderProfile[] {
  const stored = readJson<unknown>(PROVIDER_KEYS.profiles, [])
  if (!Array.isArray(stored)) return []
  return stored.filter(isProviderProfile).map(item => ({
    ...item,
    enabled: item.enabled !== false,
    protocol: modelProtocols.find(protocol => protocol === item.protocol) ?? 'auto',
    modelId: typeof item.modelId === 'string' ? item.modelId.trim() : undefined,
  }))
}

export function saveProviders(profiles: ProviderProfile[]): void {
  writeJson(PROVIDER_KEYS.profiles, profiles)
}

export function loadActiveProviderId(): string | null {
  const value = localStorage.getItem(PROVIDER_KEYS.active)
  return value && value.trim() ? value : null
}

export function saveActiveProviderId(id: string | null): void {
  if (id) localStorage.setItem(PROVIDER_KEYS.active, id)
  else localStorage.removeItem(PROVIDER_KEYS.active)
}

/**
 * Bring a legacy single-endpoint configuration forward as the first profile.
 *
 * When nothing is configured yet, a profile for the server-side endpoint is
 * still created: the Worker may hold its own key, and an empty list would make
 * the services page look broken. Nothing is deleted — `settings.apiBaseUrl` and
 * `settings.apiKey` keep their old values so an older build still signs in with
 * the same provider.
 */
export function migrateLegacyProvider(
  profiles: ProviderProfile[],
  legacy: { apiBaseUrl: string; apiKey: string },
): { profiles: ProviderProfile[]; activeId: string | null } {
  if (profiles.length) {
    const active = loadActiveProviderId()
    return { profiles, activeId: active && profiles.some(p => p.id === active) ? active : profiles[0]!.id }
  }
  const baseUrl = legacy.apiBaseUrl.trim()
  const apiKey = legacy.apiKey.trim()
  const profile: ProviderProfile = {
    id: newProviderId(),
    name: baseUrl ? '自定义接口' : 'OpenCode Go',
    baseUrl,
    apiKey,
    kind: baseUrl ? 'custom' : 'opencode-go',
    updatedAt: Date.now(),
    enabled: true,
  }
  saveProviders([profile])
  saveActiveProviderId(profile.id)
  return { profiles: [profile], activeId: profile.id }
}

export function providerHeadersFor(
  profile: (Pick<ProviderProfile, 'baseUrl' | 'apiKey' | 'protocol'> & { kind?: ProviderProfile['kind'] }) | null,
): Record<string, string> {
  if (profile?.kind === 'antigravity-acp') {
    return { 'X-Lumen-Runtime': 'antigravity' }
  }
  const headers: Record<string, string> = {}
  if (profile?.apiKey.trim()) headers['X-Api-Key'] = profile.apiKey.trim()
  const baseUrl = profile ? providerEndpoint(profile.baseUrl, profile.protocol) : ''
  if (baseUrl) headers['X-Api-Base'] = baseUrl
  if (profile?.protocol && profile.protocol !== 'auto') headers['X-Api-Protocol'] = profile.protocol
  return headers
}

/** Mask a key for display. Full keys never enter the DOM or a screenshot. */
export function maskKey(key: string): string {
  if (!key) return ''
  if (key.length <= 8) return '•'.repeat(key.length)
  return `${key.slice(0, 4)}···${key.slice(-4)}`
}

export function describeBaseUrl(baseUrl: string, kind?: ProviderProfile['kind']): string {
  if (kind === 'antigravity-acp') return 'Antigravity 官方 ACP'
  if (!baseUrl.trim()) return 'OpenCode Go 默认端点'
  try {
    const url = new URL(baseUrl)
    return `${url.origin}${url.pathname.replace(/\/$/, '')}`
  } catch {
    return baseUrl
  }
}

/**
 * Reject anything the Worker would refuse anyway, and reject it before a
 * request is attempted so the person sees the reason next to the field.
 */
export function validateBaseUrl(baseUrl: string): string | null {
  const value = baseUrl.trim()
  if (!value) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return '地址格式无效。'
  }
  if (url.protocol !== 'https:') return '只支持 https:// 地址。'
  if (url.username || url.password) return '地址里不能包含用户名或密码。'
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|\[::1\])/i.test(url.hostname)) {
    return 'Lumen 的 Worker 无法访问本机或内网地址，请使用公网可达的 HTTPS 入口。'
  }
  return null
}
