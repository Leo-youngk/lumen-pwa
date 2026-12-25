/**
 * Universal multi-provider real-time web search with keyless failover ring,
 * optional free API keys, CJK/English support, news/code vertical enrichment,
 * canonical URL deduplication, and honest error reporting.
 */
import { SaxesParser } from 'saxes'
import { canonicalizeUrl, classifySource, domainOf, validatePublicUrl } from './url-safety.mjs'

const UA = 'LumenPWA/1.0 (+https://github.com/Leo-youngk/lumen-pwa)'

function hasCjk(text) {
  return /[\u4e00-\u9fff]/.test(text)
}

function cleanSnippet(value, limit = 600) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, limit)
}

function withTimeout(signal, ms) {
  const timeout = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

/** Parse MCP Streamable HTTP response (either direct JSON or SSE `data:` frames). */
function parseMcpJsonResponse(rawText) {
  const trimmed = rawText.trim()
  if (trimmed.startsWith('{')) {
    return JSON.parse(trimmed)
  }
  const lines = trimmed.split(/\r\n|\r|\n/)
  let last = null
  for (const line of lines) {
    if (line.startsWith('data:')) {
      const payload = line.slice(5).trim()
      if (!payload || payload === '[DONE]') continue
      try { last = JSON.parse(payload) } catch {}
    }
  }
  return last
}

/** Provider 1: Keenable public search (keyless, fast EN + ZH + patents/engineering). */
async function searchKeenable(query, maxResults, { env, signal, fetchFn }) {
  const headers = {
    'Content-Type': 'application/json',
    'X-Keenable-Title': 'LumenPWA',
    'User-Agent': UA,
  }
  if (env?.KEENABLE_API_KEY) headers.Authorization = `Bearer ${env.KEENABLE_API_KEY}`
  const res = await fetchFn('https://api.keenable.ai/v1/search/public', {
    method: 'POST',
    headers,
    body: JSON.stringify({ query }),
    signal: withTimeout(signal, 8000),
  })
  if (!res.ok) throw new Error(`keenable HTTP ${res.status}`)
  const data = await res.json()
  const items = Array.isArray(data?.results) ? data.results : []
  return items.slice(0, maxResults + 2).map(item => ({
    title: cleanSnippet(item?.title, 200),
    url: item?.url,
    snippet: cleanSnippet(item?.snippet || item?.content, 700),
    publishedAt: item?.published_at || item?.date || undefined,
    provider: 'keenable',
  }))
}

/** Provider 2: Parallel MCP keyless `web_search` (fresh 2026 articles + rich excerpts). */
async function searchParallel(query, maxResults, { env, signal, fetchFn }) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'User-Agent': UA,
  }
  if (env?.PARALLEL_API_KEY) headers['x-api-key'] = env.PARALLEL_API_KEY
  const res = await fetchFn('https://search.parallel.ai/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'web_search',
        arguments: {
          objective: query,
          search_queries: [query],
          max_results: Math.min(10, maxResults + 2),
        },
      },
    }),
    signal: withTimeout(signal, 9000),
  })
  if (!res.ok) throw new Error(`parallel HTTP ${res.status}`)
  const rpc = parseMcpJsonResponse(await res.text())
  if (rpc?.error || rpc?.result?.isError) {
    throw new Error(rpc?.error?.message || 'parallel MCP error')
  }
  const text = rpc?.result?.content?.find(c => c?.type === 'text')?.text
    ?? rpc?.result?.content?.[0]?.text ?? ''
  if (!text) return []
  const parsed = JSON.parse(text)
  const items = Array.isArray(parsed?.results) ? parsed.results : []
  return items.slice(0, maxResults + 2).map(item => ({
    title: cleanSnippet(item?.title, 200),
    url: item?.url,
    snippet: cleanSnippet(Array.isArray(item?.excerpts) ? item.excerpts.join(' … ') : item?.snippet, 750),
    publishedAt: item?.publish_date || undefined,
    provider: 'parallel',
  }))
}

/** Provider 3: AnySearch REST `/v1/search` (anonymous 20/day or free key 1,000/day, strong ZH + academic). */
async function searchAnySearch(query, { topic, lang, maxResults }, { env, signal, fetchFn }) {
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': UA,
  }
  if (env?.ANYSEARCH_API_KEY) headers.Authorization = `Bearer ${env.ANYSEARCH_API_KEY}`
  const isZh = lang === 'zh' || (lang !== 'en' && hasCjk(query))
  const body = {
    query,
    limit: Math.min(10, maxResults + 2),
    zone: isZh ? 'cn' : 'intl',
    ...(topic === 'news' ? { tag: 'news' } : {}),
    ...(topic === 'code' ? { tag: 'code' } : {}),
  }
  const res = await fetchFn('https://api.anysearch.com/v1/search', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: withTimeout(signal, 9000),
  })
  if (!res.ok) throw new Error(`anysearch HTTP ${res.status}`)
  const data = await res.json()
  if (data?.code && data.code !== 0) throw new Error(`anysearch code ${data.code}: ${data.message || ''}`)
  const items = Array.isArray(data?.data?.results) ? data.data.results : []
  return items.map(item => ({
    title: cleanSnippet(item?.title, 200),
    url: item?.url,
    snippet: cleanSnippet(item?.content || item?.snippet, 750),
    publishedAt: item?.published_at || undefined,
    provider: 'anysearch',
  }))
}

/** Provider 4: Exa MCP (`web_search_exa`) with explicit rate-limit detection. */
async function searchExa(query, maxResults, { env, signal, fetchFn }) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'User-Agent': UA,
  }
  if (env?.EXA_API_KEY) headers['x-api-key'] = env.EXA_API_KEY
  const res = await fetchFn('https://mcp.exa.ai/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'web_search_exa',
        arguments: { query, numResults: Math.min(8, maxResults + 1) },
      },
    }),
    signal: withTimeout(signal, 8000),
  })
  if (!res.ok) throw new Error(`exa HTTP ${res.status}`)
  const rpc = parseMcpJsonResponse(await res.text())
  if (rpc?.error || rpc?.result?.isError || rpc?.result?._meta?.['ai.exa/rateLimited']) {
    throw new Error('exa rate limited or unavailable')
  }
  const text = rpc?.result?.content?.map(c => c?.text || '').join('\n') || ''
  if (!text.trim() || /hit exa'?s free mcp rate limit/i.test(text)) {
    throw new Error('exa rate limited')
  }
  // Exa MCP returns structured blocks like `Title: ...\nURL: ...\nText: ...`
  const results = []
  const blocks = text.split(/\n(?=Title:\s)/)
  for (const block of blocks) {
    const title = /^Title:\s*(.+)$/m.exec(block)?.[1]?.trim()
    const url = /^URL:\s*(https?:\/\/\S+)$/m.exec(block)?.[1]?.trim()
    const pub = /^Published Date:\s*(.+)$/m.exec(block)?.[1]?.trim()
    const bodyMatch = /^Text:\s*([\s\S]+)$/m.exec(block)
    if (url) {
      results.push({
        title: cleanSnippet(title || domainOf(url), 200),
        url,
        snippet: cleanSnippet(bodyMatch?.[1] || '', 700),
        publishedAt: pub || undefined,
        provider: 'exa',
      })
    }
  }
  return results
}

/** Vertical Enricher: Google News RSS (keyless, fast real-time EN + ZH headlines). */
async function searchGoogleNewsRss(query, lang, maxResults, { signal, fetchFn }) {
  const isZh = lang === 'zh' || (lang !== 'en' && hasCjk(query))
  const params = new URLSearchParams({
    q: query,
    hl: isZh ? 'zh-CN' : 'en-US',
    gl: isZh ? 'CN' : 'US',
    ceid: isZh ? 'CN:zh-Hans' : 'US:en',
  })
  const res = await fetchFn(`https://news.google.com/rss/search?${params}`, {
    headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/xml' },
    signal: withTimeout(signal, 6000),
  })
  if (!res.ok) throw new Error(`gnews HTTP ${res.status}`)
  const xml = await res.text()
  const items = []
  const parser = new SaxesParser()
  let current = null
  let field = ''
  let sourceUrl = ''
  parser.on('opentag', node => {
    if (node.name === 'item') {
      current = { title: '', url: '', snippet: '', publishedAt: '', sourceName: '' }
      sourceUrl = ''
    } else if (current) {
      field = node.name
      if (node.name === 'source' && node.attributes?.url) sourceUrl = node.attributes.url
    }
  })
  parser.on('text', text => {
    if (!current || !field) return
    if (field === 'title') current.title += text
    else if (field === 'link') current.url += text
    else if (field === 'pubDate') current.publishedAt += text
    else if (field === 'source') current.sourceName += text
    else if (field === 'description') current.snippet += text
  })
  parser.on('closetag', node => {
    if (node.name === 'item' && current) {
      const cleanDesc = current.snippet.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
      items.push({
        title: cleanSnippet(current.title, 200),
        url: current.url.trim(),
        snippet: cleanSnippet(current.sourceName ? `[${current.sourceName.trim()}] ${cleanDesc}` : cleanDesc, 450),
        publishedAt: current.publishedAt.trim() || undefined,
        publisherUrl: sourceUrl || undefined,
        provider: 'google_news',
        hintKind: 'news',
      })
      current = null
    }
    field = ''
  })
  try { parser.write(xml).close() } catch {}
  return items.slice(0, maxResults)
}

/** Vertical Enricher: GitHub Repositories Search API (zero-key) for open-source queries. */
async function searchGitHubRepos(query, maxResults, { signal, fetchFn }) {
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&per_page=${Math.min(4, maxResults)}`
  const res = await fetchFn(url, {
    headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' },
    signal: withTimeout(signal, 6000),
  })
  if (!res.ok) throw new Error(`github HTTP ${res.status}`)
  const data = await res.json()
  return (data?.items ?? [])
    .filter(repo => (repo.stargazers_count ?? 0) >= 50)
    .map(repo => ({
      title: `${repo.full_name}${repo.stargazers_count ? ` (★${repo.stargazers_count.toLocaleString('en-US')})` : ''}`,
      url: repo.html_url,
      snippet: cleanSnippet([
        repo.description,
        repo.language ? `Language: ${repo.language}` : '',
        repo.pushed_at ? `Updated: ${repo.pushed_at.slice(0, 10)}` : '',
        repo.license?.spdx_id ? `License: ${repo.license.spdx_id}` : '',
      ].filter(Boolean).join(' · '), 450),
      publishedAt: repo.pushed_at?.slice(0, 10) || undefined,
      provider: 'github',
      hintKind: 'web',
    }))
}

/** Vertical Enricher: Hacker News Algolia API (zero-key). */
async function searchHackerNews(query, maxResults, { signal, fetchFn }) {
  const url = `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=story&hitsPerPage=${Math.min(4, maxResults)}`
  const res = await fetchFn(url, {
    headers: { 'User-Agent': UA },
    signal: withTimeout(signal, 5000),
  })
  if (!res.ok) throw new Error(`hn HTTP ${res.status}`)
  const data = await res.json()
  return (data?.hits ?? []).filter(h => h?.url || h?.objectID).map(h => ({
    title: cleanSnippet(h.title, 200),
    url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
    snippet: cleanSnippet(`Hacker News (${h.points ?? 0} points, ${h.num_comments ?? 0} comments)`, 300),
    publishedAt: h.created_at?.slice(0, 10) || undefined,
    provider: 'hackernews',
  }))
}

/** Reliable encyclopedic fallback: Wikipedia API (EN / ZH with Wikimedia-compliant UA). */
async function searchWikipedia(query, lang, maxResults, { signal, fetchFn }) {
  const isZh = lang === 'zh' || (lang !== 'en' && hasCjk(query))
  const host = isZh ? 'zh.wikipedia.org' : 'en.wikipedia.org'
  const url = `https://${host}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=${Math.min(4, maxResults)}&utf8=1`
  const res = await fetchFn(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: withTimeout(signal, 6000),
  })
  if (!res.ok) throw new Error(`wikipedia HTTP ${res.status}`)
  const data = await res.json()
  return (data?.query?.search ?? []).map(item => ({
    title: `${item.title} - Wikipedia`,
    url: `https://${host}/wiki/${encodeURIComponent(String(item.title).replace(/ /g, '_'))}`,
    snippet: cleanSnippet(String(item.snippet || '').replace(/<[^>]+>/g, ''), 500),
    publishedAt: item.timestamp?.slice(0, 10) || undefined,
    provider: 'wikipedia',
    hintKind: 'encyclopedia',
  }))
}

function isOpenSourceCodeQuery(query, topic) {
  if (topic === 'code') return true
  return /\b(?:github|open[- ]?source|repo|repository|library|framework|sdk|cli|mcp)\b|开源|项目|代码库|框架/i.test(query)
}

function dedupeAndRank(rawItems, maxResults) {
  const PRIMARY_PROVIDERS = new Set(['keenable', 'parallel', 'anysearch', 'exa'])
  const byUrl = new Map()
  const providerRank = new Map()
  for (const item of rawItems) {
    if (!item?.url) continue
    const checked = validatePublicUrl(item.url)
    if (!checked.ok) continue
    const canon = canonicalizeUrl(item.url)
    const idx = providerRank.get(item.provider) ?? 0
    providerRank.set(item.provider, idx + 1)
    const existing = byUrl.get(canon)
    const entry = {
      title: item.title || domainOf(canon),
      url: canon,
      domain: domainOf(canon),
      kind: classifySource(canon, item.hintKind),
      snippet: item.snippet || '',
      publishedAt: item.publishedAt,
      providers: [item.provider],
      bestRank: idx,
      fromPrimary: PRIMARY_PROVIDERS.has(item.provider),
      evidenceLevel: 'snippet',
    }
    if (!existing) {
      byUrl.set(canon, entry)
    } else {
      if (!existing.providers.includes(item.provider)) existing.providers.push(item.provider)
      existing.bestRank = Math.min(existing.bestRank, idx)
      existing.fromPrimary ||= entry.fromPrimary
      if (entry.snippet.length > existing.snippet.length) existing.snippet = entry.snippet
      if (!existing.publishedAt && entry.publishedAt) existing.publishedAt = entry.publishedAt
      if (existing.title === existing.domain && entry.title !== entry.domain) existing.title = entry.title
    }
  }

  // Score: primary search rank + multi-provider corroboration + snippet richness + provenance
  const ranked = [...byUrl.values()].sort((a, b) => {
    const score = item => {
      let s = item.providers.length * 32
      s += item.fromPrimary ? 24 : 0
      s += Math.max(0, 18 - item.bestRank * 3)
      if (item.kind === 'academic' || item.kind === 'official') s += 10
      else if (item.kind === 'news' || item.kind === 'encyclopedia') s += 6
      s += Math.min(18, Math.floor(item.snippet.length / 40))
      if (item.publishedAt) s += 4
      return s
    }
    return score(b) - score(a)
  })
  return ranked.slice(0, maxResults).map(({ bestRank: _r, fromPrimary: _p, ...clean }) => clean)
}

/**
 * Execute a universal web search across free/open-access providers with failover.
 */
export async function webSearch(params, ctx = {}) {
  const query = typeof params?.query === 'string' ? params.query.trim().slice(0, 300) : ''
  if (query.length < 2) {
    return { ok: false, query, error: '搜索关键词过短，请提供具体查询词。', results: [], triedProviders: [] }
  }
  const topic = ['general', 'news', 'code'].includes(params?.topic) ? params.topic : 'general'
  const lang = ['auto', 'zh', 'en'].includes(params?.lang) ? params.lang : 'auto'
  const maxResults = Math.max(1, Math.min(10, Number(params?.max_results ?? params?.maxResults) || 6))
  const fetchFn = ctx.fetchFn ?? fetch
  const env = ctx.env ?? {}
  const signal = ctx.signal

  const primaryOrder = env?.ANYSEARCH_API_KEY
    ? ['anysearch', 'keenable', 'parallel', 'exa']
    : ['keenable', 'parallel', 'anysearch', 'exa']

  const triedProviders = []
  const errors = []
  const collected = []

  const runProvider = async name => {
    triedProviders.push(name)
    try {
      if (name === 'keenable') return await searchKeenable(query, maxResults, { env, signal, fetchFn })
      if (name === 'parallel') return await searchParallel(query, maxResults, { env, signal, fetchFn })
      if (name === 'anysearch') return await searchAnySearch(query, { topic, lang, maxResults }, { env, signal, fetchFn })
      if (name === 'exa') return await searchExa(query, maxResults, { env, signal, fetchFn })
      return []
    } catch (err) {
      errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`)
      return []
    }
  }

  // Launch primary provider(s) + targeted vertical enricher in parallel when appropriate.
  const parallelTasks = []
  if (topic === 'news') {
    triedProviders.push('google_news')
    parallelTasks.push(
      searchGoogleNewsRss(query, lang, Math.min(5, maxResults), { signal, fetchFn })
        .catch(err => { errors.push(`google_news: ${err?.message || err}`); return [] }),
    )
  } else if (isOpenSourceCodeQuery(query, topic)) {
    triedProviders.push('github', 'hackernews')
    // Strip CJK/filler words for GitHub query if mixed, keeping meaningful keywords
    const ghQuery = query.replace(/最近|比较优秀|推荐|有哪些|好的|202\d/g, ' ').replace(/\s+/g, ' ').trim() || query
    parallelTasks.push(
      searchGitHubRepos(ghQuery, 4, { signal, fetchFn })
        .catch(err => { errors.push(`github: ${err?.message || err}`); return [] }),
      searchHackerNews(query, 3, { signal, fetchFn })
        .catch(err => { errors.push(`hackernews: ${err?.message || err}`); return [] }),
    )
  }

  // Try providers in failover order until we have strong coverage (at least 4 distinct hits
  // or 2 providers succeeded so we have cross-source corroboration without spamming).
  let primarySucceeded = 0
  for (const provider of primaryOrder) {
    if (signal?.aborted) break
    const items = await runProvider(provider)
    if (items.length > 0) {
      collected.push(...items)
      primarySucceeded += 1
      // One fast high-precision provider with >=5 results is usually plenty unless it's a thin hit;
      // grab a second provider if fewer than 5 hits for better diversity.
      if (collected.length >= maxResults && primarySucceeded >= 1) break
      if (primarySucceeded >= 2) break
    }
  }

  if (parallelTasks.length) {
    const extras = await Promise.all(parallelTasks)
    for (const batch of extras) collected.push(...batch)
  }

  // Encyclopedic fallback if primary web engines all failed or returned very little
  if (collected.length < 2 && !signal?.aborted) {
    triedProviders.push('wikipedia')
    try {
      collected.push(...await searchWikipedia(query, lang, 3, { signal, fetchFn }))
    } catch (err) {
      errors.push(`wikipedia: ${err?.message || err}`)
    }
  }

  const results = dedupeAndRank(collected, maxResults)
  if (!results.length) {
    return {
      ok: false,
      query,
      error: errors.length
        ? `当前搜索源均未返回有效结果（${errors.slice(0, 3).join('; ')}）。请换一组关键词重试或诚实说明搜索受限。`
        : '未找到与该关键词匹配的公开网页结果。',
      results: [],
      triedProviders,
    }
  }

  return {
    ok: true,
    query,
    topic,
    evidenceNote: '以下仅为搜索摘要与片段（snippet），不等于已阅读全文；需要准确细节、数据、论点或论文正文时，请对目标链接调用 web_fetch。',
    results,
    triedProviders,
  }
}
