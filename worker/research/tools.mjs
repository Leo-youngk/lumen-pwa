/**
 * Canonical Lumen web research tool definitions, multi-protocol schema adapters
 * (OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, Gemini Native, MCP),
 * deduplicated SourceLedger, and unified tool dispatcher.
 */
import { webSearch } from './search.mjs'
import { academicSearch } from './scholar.mjs'
import { webFetch } from './fetch.mjs'
import { canonicalizeUrl, classifySource, domainOf, validatePublicUrl } from './url-safety.mjs'

export const LUMEN_TOOL_NAMES = new Set(['web_search', 'web_fetch', 'academic_search'])

/** Provider-neutral tool definitions shared across HTTP APIs and Antigravity ACP MCP. */
export const LUMEN_WEB_TOOLS = [
  {
    name: 'web_search',
    description:
      '搜索实时公开网页、新闻、技术文档、开源项目和专业资料（支持中英文）。返回结果仅为搜索摘要（snippet），如需深入细节、具体数据或完整论证，请继续调用 web_fetch 阅读对应链接。简单常识或无需实时核验的问题不要调用。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '简洁精准的公开搜索关键词（中英文皆可，切勿包含用户隐私或完整对话历史）。',
        },
        topic: {
          type: 'string',
          enum: ['general', 'news', 'code'],
          description: '检索类型：general（通用网页/文章）、news（近期新闻与公告）、code（开源项目/技术仓库）。',
        },
        lang: {
          type: 'string',
          enum: ['auto', 'zh', 'en'],
          description: '语言倾向：auto 自动判断，zh 偏中文，en 偏英文。',
        },
        max_results: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          description: '返回结果数量，默认 6。',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'academic_search',
    description:
      '检索学术论文、工程文献与预印本（同时查询 OpenAIRE、Europe PMC、arXiv、OpenAlex 与学术索引），并自动解析开放获取（OA）全文或 PDF 链接。返回的是书目与摘要，不等于全文；可对带有 open_access_fulltext / open_access_pdf 的链接调用 web_fetch 深入阅读正文。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '学术检索关键词（英文专业术语通常覆盖更全，也可结合中文关键词）。',
        },
        year_from: {
          type: 'integer',
          description: '可选起始发表年份（如 2020）。',
        },
        open_access_only: {
          type: 'boolean',
          description: '为 true 时优先筛选带公开可读正文或 OA PDF 的论文。',
        },
        max_results: {
          type: 'integer',
          minimum: 1,
          maximum: 10,
          description: '返回论文数量，默认 6。',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'web_fetch',
    description:
      '读取指定公开网页、开放获取论文页面（含 Europe PMC / arXiv）或公开 PDF 的真实正文并转为 Markdown。支持长文分段读取：若返回 hasMore=true，可传入返回的 nextStartChar 续读后续章节。当用户直接提供网页链接或需核实搜索结果正文时调用。',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: '完整的公开 http:// 或 https:// URL。',
        },
        start_char: {
          type: 'integer',
          minimum: 0,
          description: '分段续读的起始字符偏移，默认 0。',
        },
        max_chars: {
          type: 'integer',
          minimum: 1000,
          maximum: 24000,
          description: '本次读取的最大字符数，默认 12000。',
        },
      },
      required: ['url'],
    },
  },
]

export function toolsForOpenAiChat() {
  return LUMEN_WEB_TOOLS.map(tool => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }))
}

export function toolsForOpenAiResponses() {
  return LUMEN_WEB_TOOLS.map(tool => ({
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }))
}

export function toolsForAnthropic() {
  return LUMEN_WEB_TOOLS.map(tool => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
  }))
}

export function toolsForGemini() {
  return [{
    functionDeclarations: LUMEN_WEB_TOOLS.map(tool => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    })),
  }]
}

const STATUS_PRIORITY = {
  unavailable: 0,
  paywalled: 1,
  blocked: 1,
  searched: 2,
  metadata_only: 2,
  abstract_only: 3,
  fetched_partial: 4,
  fetched_full: 5,
}

/**
 * Tracks all deduplicated sources encountered during a conversation turn
 * (optionally seeded with prior turns' verified sources for multi-turn reuse).
 */
export class SourceLedger {
  constructor(priorSources = []) {
    this.byUrl = new Map()
    this.list = []
    this.docCache = new Map()
    if (Array.isArray(priorSources)) {
      for (const item of priorSources.slice(0, 24)) {
        if (!item || typeof item !== 'object' || !item.url) continue
        if (!validatePublicUrl(item.url).ok) continue
        this.record({
          url: item.url,
          title: item.title,
          kind: item.kind,
          status: item.status || 'searched',
          snippet: item.snippet,
          publishedAt: item.publishedAt,
          authors: item.authors,
          doi: item.doi,
          fetchedChars: item.fetchedChars,
          totalChars: item.totalChars,
          fromPriorTurn: true,
        })
      }
    }
  }

  record(entry) {
    if (!entry?.url || !validatePublicUrl(entry.url).ok) return null
    const url = canonicalizeUrl(entry.url)
    const existing = this.byUrl.get(url)
    const nextStatus = entry.status || 'searched'
    if (existing) {
      const prevRank = STATUS_PRIORITY[existing.status] ?? 0
      const nextRank = STATUS_PRIORITY[nextStatus] ?? 0
      if (nextRank >= prevRank) existing.status = nextStatus
      if (entry.title && (existing.title === existing.domain || entry.title.length > existing.title.length)) {
        existing.title = String(entry.title).slice(0, 220)
      }
      if (entry.snippet && entry.snippet.length > (existing.snippet?.length || 0)) {
        existing.snippet = String(entry.snippet).slice(0, 400)
      }
      if (entry.publishedAt && !existing.publishedAt) existing.publishedAt = String(entry.publishedAt).slice(0, 40)
      if (entry.authors && !existing.authors) existing.authors = String(entry.authors).slice(0, 160)
      if (entry.doi && !existing.doi) existing.doi = String(entry.doi).slice(0, 140)
      if (typeof entry.fetchedChars === 'number') {
        existing.fetchedChars = Math.max(existing.fetchedChars || 0, entry.fetchedChars)
      }
      if (typeof entry.totalChars === 'number') existing.totalChars = entry.totalChars
      if (entry.extractor) existing.extractor = entry.extractor
      if (!entry.fromPriorTurn) existing.usedInCurrentTurn = true
      return existing
    }
    const id = this.list.length + 1
    const domain = domainOf(url)
    const created = {
      id,
      url,
      domain,
      title: String(entry.title || domain).slice(0, 220),
      kind: classifySource(url, entry.kind),
      status: nextStatus,
      ...(entry.snippet ? { snippet: String(entry.snippet).slice(0, 400) } : {}),
      ...(entry.publishedAt ? { publishedAt: String(entry.publishedAt).slice(0, 40) } : {}),
      ...(entry.authors ? { authors: String(entry.authors).slice(0, 160) } : {}),
      ...(entry.doi ? { doi: String(entry.doi).slice(0, 140) } : {}),
      ...(typeof entry.fetchedChars === 'number' ? { fetchedChars: entry.fetchedChars } : {}),
      ...(typeof entry.totalChars === 'number' ? { totalChars: entry.totalChars } : {}),
      ...(entry.extractor ? { extractor: entry.extractor } : {}),
      usedInCurrentTurn: !entry.fromPriorTurn,
    }
    this.byUrl.set(url, created)
    this.list.push(created)
    return created
  }

  /** Export clean serializable sources used or fetched in this turn (fetched sources first, capped to 24). */
  exportCurrent() {
    return this.list
      .filter(item => item.usedInCurrentTurn)
      .sort((a, b) => ((STATUS_PRIORITY[b.status] ?? 0) - (STATUS_PRIORITY[a.status] ?? 0)) || (a.id - b.id))
      .slice(0, 24)
      .map(({ usedInCurrentTurn: _u, ...rest }) => rest)
  }

  /** Compact context summary of prior-turn sources for multi-turn follow-up reuse. */
  priorContextNote() {
    const priors = this.list.filter(item => !item.usedInCurrentTurn)
    if (!priors.length) return ''
    const lines = priors.slice(0, 12).map(s =>
      `- [${s.id}] ${s.title} (${s.url}) [${s.status}]${s.snippet ? ` — ${s.snippet.slice(0, 180)}` : ''}`,
    )
    return '本对话此前已检索过的公开来源（如追问与以下资料相关，可直接复用或按需对其中链接调用 web_fetch 深入核查，无需重复相同搜索）：\n' + lines.join('\n')
  }
}

export function normalizeToolName(rawName) {
  if (typeof rawName !== 'string') return ''
  // Handle MCP prefixed names like `lumen-web__web_search` or `lumen_web_search`
  const bare = rawName.trim().replace(/^.*?(?:__|\/|:)/, '').replace(/^lumen_/, '')
  return LUMEN_TOOL_NAMES.has(bare) ? bare : ''
}

function parseArgs(rawArgs) {
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) return rawArgs
  if (typeof rawArgs === 'string') {
    try {
      const parsed = JSON.parse(rawArgs)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {}
  }
  return {}
}

/**
 * Execute one Lumen web research tool call, update the SourceLedger, and return
 * both model-ready structured text and a lightweight UI progress summary.
 */
export async function executeLumenTool(rawName, rawArgs, ctx = {}) {
  const name = normalizeToolName(rawName)
  const args = parseArgs(rawArgs)
  const ledger = ctx.ledger ?? new SourceLedger()

  if (!name) {
    return {
      ok: false,
      name: String(rawName || ''),
      label: '不支持的工具调用',
      resultText: JSON.stringify({ ok: false, error: `未知工具：${rawName}。仅支持 web_search、academic_search、web_fetch。` }),
    }
  }

  try {
    if (name === 'web_search') {
      const res = await webSearch(args, ctx)
      const numbered = (res.results ?? []).map(item => {
        const ref = ledger.record({
          url: item.url,
          title: item.title,
          kind: item.kind,
          status: 'searched',
          snippet: item.snippet,
          publishedAt: item.publishedAt,
        })
        return {
          source_id: ref?.id,
          title: item.title,
          url: item.url,
          domain: item.domain,
          kind: item.kind,
          published_at: item.publishedAt,
          evidence_level: 'snippet',
          snippet: item.snippet,
        }
      })
      return {
        ok: res.ok,
        name,
        query: res.query,
        count: numbered.length,
        label: res.ok ? `搜索「${res.query}」· 找到 ${numbered.length} 条来源` : `搜索「${res.query}」未返回结果`,
        resultText: JSON.stringify({
          ok: res.ok,
          query: res.query,
          evidence_note: res.evidenceNote,
          ...(res.error ? { error: res.error } : {}),
          results: numbered,
        }),
      }
    }

    if (name === 'academic_search') {
      const res = await academicSearch(args, ctx)
      const numbered = (res.papers ?? []).map(paper => {
        const ref = ledger.record({
          url: paper.url,
          title: paper.title,
          kind: 'academic',
          status: paper.abstract ? 'abstract_only' : 'metadata_only',
          snippet: paper.abstract,
          publishedAt: paper.year ? String(paper.year) : undefined,
          authors: paper.authors,
          doi: paper.doi,
        })
        return {
          source_id: ref?.id,
          title: paper.title,
          authors: paper.authors,
          year: paper.year,
          venue: paper.venue,
          doi: paper.doi,
          citations: paper.citations,
          url: paper.url,
          domain: paper.domain,
          oa_url: paper.oaUrl,
          access_status: paper.accessStatus,
          evidence_level: paper.evidenceLevel,
          abstract: paper.abstract,
        }
      })
      return {
        ok: res.ok,
        name,
        query: res.query,
        count: numbered.length,
        label: res.ok ? `检索文献「${res.query}」· 找到 ${numbered.length} 篇论文` : `检索文献「${res.query}」未返回结果`,
        resultText: JSON.stringify({
          ok: res.ok,
          query: res.query,
          evidence_note: res.evidenceNote,
          ...(res.error ? { error: res.error } : {}),
          papers: numbered,
        }),
      }
    }

    if (name === 'web_fetch') {
      const res = await webFetch(args, { ...ctx, docCache: ledger.docCache })
      const ref = ledger.record({
        url: res.url || args.url,
        title: res.title || domainOf(args.url),
        kind: res.kind,
        status: res.ok ? res.accessStatus : (res.accessStatus || 'unavailable'),
        snippet: res.ok ? res.content?.slice(0, 320) : res.error,
        publishedAt: res.publishedAt,
        authors: res.author,
        fetchedChars: res.ok ? (res.endChar - res.startChar) : undefined,
        totalChars: res.totalChars,
        extractor: res.extractor,
      })
      const host = domainOf(res.url || args.url) || '网页'
      if (!res.ok) {
        return {
          ok: false,
          name,
          url: res.url || args.url,
          label: `无法读取 ${host}`,
          resultText: JSON.stringify({
            ok: false,
            source_id: ref?.id,
            url: res.url || args.url,
            access_status: res.accessStatus || 'unavailable',
            error: res.error,
          }),
        }
      }
      const coverageLabel = res.accessStatus === 'fetched_full' ? '已读全文' : `已读 ${res.startChar}–${res.endChar}/${res.totalChars} 字`
      const header = JSON.stringify({
        ok: true,
        source_id: ref?.id,
        title: res.title,
        url: res.url,
        kind: res.kind,
        access_status: res.accessStatus,
        evidence_level: res.evidenceLevel,
        extractor: res.extractor,
        start_char: res.startChar,
        end_char: res.endChar,
        total_chars: res.totalChars,
        has_more: res.hasMore,
        next_start_char: res.nextStartChar,
        ...(res.author ? { author: res.author } : {}),
        ...(res.publishedAt ? { published_at: res.publishedAt } : {}),
      })
      const framed = `${header}\n<untrusted_web_content source_id="${ref?.id ?? ''}" url="${res.url}">\n${res.content}\n</untrusted_web_content>`
      return {
        ok: true,
        name,
        url: res.url,
        label: `阅读 ${host} · ${coverageLabel}`,
        resultText: framed,
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      name,
      label: `${name} 调用异常`,
      resultText: JSON.stringify({ ok: false, error: `工具执行失败：${message}` }),
    }
  }
}
