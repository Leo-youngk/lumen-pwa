/**
 * Multi-source open academic paper search & legal open-access PDF resolver.
 * Fans out concurrently across OpenAIRE, Europe PMC, arXiv, AnySearch academic,
 * OpenAlex (optional free key / unlimited single-DOI), Crossref, and Unpaywall.
 */
import { SaxesParser } from 'saxes'
import { canonicalizeUrl, domainOf, validatePublicUrl } from './url-safety.mjs'

const UA = 'LumenPWA/1.0 (mailto:lumen-pwa@819273.xyz; +https://github.com/Leo-youngk/lumen-pwa)'
const UNPAYWALL_EMAIL = 'lumen-pwa@819273.xyz'

function withTimeout(signal, ms) {
  const timeout = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

function cleanText(value, limit = 800) {
  if (typeof value !== 'string') return ''
  return value.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit)
}

function normalizeDoi(raw) {
  if (typeof raw !== 'string') return ''
  const match = /(10\.\d{4,9}\/[^\s"<>]+)/i.exec(raw.trim())
  return match ? match[1].replace(/[.,;)\]]+$/, '').toLowerCase() : ''
}

function normalizeTitleKey(title) {
  return String(title || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '').slice(0, 96)
}

function decodeOpenAlexAbstract(inverted) {
  if (!inverted || typeof inverted !== 'object') return ''
  const words = []
  for (const [word, positions] of Object.entries(inverted)) {
    if (!Array.isArray(positions)) continue
    for (const pos of positions) {
      if (Number.isInteger(pos) && pos >= 0 && pos < 1200) words[pos] = word
    }
  }
  return cleanText(words.filter(Boolean).join(' '), 900)
}

/** Source 1: Europe PMC (zero-key, abstracts + direct OA full-text JATS XML via pmcid). */
async function queryEuropePmc(query, yearFrom, maxResults, { signal, fetchFn }) {
  const tokens = query.split(/\s+/).filter(t => t.length >= 3 && !/^(?:the|and|for|with|from|into|of|in|on|to|by|a|an)$/i.test(t))
  const core = tokens.length >= 2
    ? tokens.slice(0, 5).map(t => `TITLE_ABS:"${t.replace(/"/g, '')}"`).join(' AND ')
    : query
  const q = yearFrom ? `(${core}) AND PUB_YEAR:[${yearFrom} TO 2030]` : core
  const params = new URLSearchParams({
    query: q,
    format: 'json',
    pageSize: String(Math.min(8, maxResults + 2)),
    resultType: 'core',
    sort: 'RELEVANCE',
  })
  const res = await fetchFn(`https://www.ebi.ac.uk/europepmc/webservices/rest/search?${params}`, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: withTimeout(signal, 7000),
  })
  if (!res.ok) throw new Error(`europepmc HTTP ${res.status}`)
  const data = await res.json()
  return (data?.resultList?.result ?? []).map(item => {
    const doi = normalizeDoi(item.doi)
    const pmcid = typeof item.pmcid === 'string' && /^PMC\d+$/i.test(item.pmcid) ? item.pmcid.toUpperCase() : ''
    const isOa = item.isOpenAccess === 'Y' && Boolean(pmcid)
    const fullTextUrl = isOa
      ? `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`
      : item.fullTextUrlList?.fullTextUrl?.find(u => u?.availabilityCode === 'OA' && u?.url)?.url
    const fallbackUrl = fullTextUrl || (doi ? `https://doi.org/${doi}` : `https://europepmc.org/article/${item.source || 'MED'}/${item.id}`)
    return {
      title: cleanText(item.title, 260),
      authors: cleanText(item.authorString, 180),
      year: Number(item.pubYear) || undefined,
      venue: cleanText(item.journalTitle || item.journalInfo?.journal?.title, 120),
      doi: doi || undefined,
      pmcid: pmcid || undefined,
      abstract: cleanText(item.abstractText, 900),
      url: fallbackUrl,
      oaUrl: fullTextUrl || undefined,
      citations: Number.isInteger(item.citedByCount) ? item.citedByCount : undefined,
      provider: 'europepmc',
    }
  }).filter(p => p.title)
}

/** Source 2: OpenAIRE Graph v2 (zero-key, broad engineering + European/global OA coverage). */
async function queryOpenAire(query, yearFrom, maxResults, { signal, fetchFn }) {
  const params = new URLSearchParams({
    search: query,
    pageSize: String(Math.min(8, maxResults + 2)),
  })
  if (yearFrom) params.set('fromPublicationDate', `${yearFrom}-01-01`)
  const res = await fetchFn(`https://api.openaire.eu/graph/v2/researchProducts?${params}`, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: withTimeout(signal, 7500),
  })
  if (!res.ok) throw new Error(`openaire HTTP ${res.status}`)
  const data = await res.json()
  return (data?.results ?? []).map(item => {
    const pids = Array.isArray(item.pids) ? item.pids : []
    const doiPid = pids.find(p => p?.scheme === 'doi')?.value
    const doi = normalizeDoi(doiPid)
    const authors = (item.authors ?? []).slice(0, 4).map(a => a?.fullName || a?.name).filter(Boolean).join(', ')
    const year = Number(String(item.publicationDate || '').slice(0, 4)) || undefined
    const instances = Array.isArray(item.instances) ? item.instances : []
    let oaUrl = ''
    let bestUrl = ''
    for (const inst of instances) {
      const urls = Array.isArray(inst?.urls) ? inst.urls : []
      const open = /open/i.test(inst?.accessRight?.label || '')
      for (const u of urls) {
        if (!validatePublicUrl(u).ok) continue
        if (!bestUrl) bestUrl = u
        if (open && (!oaUrl || /\.pdf(?:$|\?)/i.test(u))) oaUrl = u
      }
    }
    const url = oaUrl || bestUrl || (doi ? `https://doi.org/${doi}` : '')
    const desc = Array.isArray(item.descriptions) ? item.descriptions.join(' ') : ''
    return {
      title: cleanText(item.mainTitle, 260),
      authors: cleanText(authors, 180),
      year,
      venue: cleanText(item.container?.name || item.publisher, 120),
      doi: doi || undefined,
      abstract: cleanText(desc, 900),
      url,
      oaUrl: oaUrl || undefined,
      provider: 'openaire',
    }
  }).filter(p => p.title && p.url)
}

/** Source 3: arXiv Atom API (zero-key, direct abstracts + HTML/PDF full text). */
async function queryArxiv(query, yearFrom, maxResults, { signal, fetchFn }) {
  const cleanQuery = query.replace(/[^\w\s-]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleanQuery) return []
  const params = new URLSearchParams({
    search_query: `all:${cleanQuery}`,
    start: '0',
    max_results: String(Math.min(6, maxResults)),
    sortBy: 'relevance',
  })
  const res = await fetchFn(`https://export.arxiv.org/api/query?${params}`, {
    headers: { 'User-Agent': UA, Accept: 'application/atom+xml' },
    signal: withTimeout(signal, 7000),
  })
  if (!res.ok) throw new Error(`arxiv HTTP ${res.status}`)
  const xml = await res.text()
  const entries = []
  const parser = new SaxesParser()
  let cur = null
  let field = ''
  let inAuthor = false
  parser.on('opentag', node => {
    const name = node.name.split(':').at(-1)
    if (name === 'entry') {
      cur = { id: '', title: '', abstract: '', authors: [], published: '', pdf: '', doi: '' }
    } else if (cur) {
      if (name === 'author') inAuthor = true
      else if (name === 'link' && node.attributes?.title === 'pdf' && node.attributes?.href) {
        cur.pdf = node.attributes.href
      } else {
        field = name
      }
    }
  })
  parser.on('text', text => {
    if (!cur || !field) return
    if (inAuthor && field === 'name') cur.authors.push(text.trim())
    else if (field === 'id') cur.id += text
    else if (field === 'title') cur.title += text
    else if (field === 'summary') cur.abstract += text
    else if (field === 'published') cur.published += text
    else if (field === 'doi') cur.doi += text
  })
  parser.on('closetag', node => {
    const name = node.name.split(':').at(-1)
    if (name === 'author') inAuthor = false
    if (name === 'entry' && cur) {
      const year = Number(cur.published.slice(0, 4)) || undefined
      if (!yearFrom || !year || year >= yearFrom) {
        const arxivId = /arxiv\.org\/abs\/([^\s/]+)$/i.exec(cur.id.trim())?.[1]
        const htmlUrl = arxivId ? `https://arxiv.org/html/${arxivId}` : ''
        const pdfUrl = cur.pdf || (arxivId ? `https://arxiv.org/pdf/${arxivId}` : cur.id.trim())
        entries.push({
          title: cleanText(cur.title, 260),
          authors: cleanText(cur.authors.filter(Boolean).slice(0, 4).join(', '), 180),
          year,
          venue: 'arXiv',
          doi: normalizeDoi(cur.doi) || undefined,
          arxivId: arxivId || undefined,
          abstract: cleanText(cur.abstract, 900),
          url: cur.id.trim() || pdfUrl,
          oaUrl: pdfUrl || htmlUrl || undefined,
          provider: 'arxiv',
        })
      }
      cur = null
    }
    field = ''
  })
  try { parser.write(xml).close() } catch {}
  return entries.filter(p => p.title && p.url)
}

/** Source 4: AnySearch `academic.paper` vertical (catches engineering conference PDFs & citations). */
async function queryAnySearchAcademic(query, maxResults, { env, signal, fetchFn }) {
  const headers = { 'Content-Type': 'application/json', 'User-Agent': UA }
  if (env?.ANYSEARCH_API_KEY) headers.Authorization = `Bearer ${env.ANYSEARCH_API_KEY}`
  const res = await fetchFn('https://api.anysearch.com/v1/search', {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, tag: 'academic.paper', limit: Math.min(6, maxResults) }),
    signal: withTimeout(signal, 8000),
  })
  if (!res.ok) throw new Error(`anysearch-academic HTTP ${res.status}`)
  const data = await res.json()
  if (data?.code && data.code !== 0) throw new Error(`anysearch code ${data.code}`)
  return (data?.data?.results ?? []).map(item => {
    const url = item?.url || ''
    const doi = normalizeDoi(url) || normalizeDoi(item?.content || '')
    const isPdf = /\.pdf(?:$|\?)|viewcontent\.cgi|\/pdf\//i.test(url)
    const yearMatch = /\b(19\d\d|20[0-2]\d)\b/.exec(`${item?.snippet || ''} ${item?.published_at || ''}`)
    return {
      title: cleanText(item?.title, 260),
      authors: '',
      year: yearMatch ? Number(yearMatch[1]) : undefined,
      venue: '',
      doi: doi || undefined,
      abstract: cleanText(item?.content || item?.snippet, 900),
      url,
      oaUrl: isPdf ? url : undefined,
      provider: 'anysearch_academic',
    }
  }).filter(p => p.title && validatePublicUrl(p.url).ok)
}

/** Source 5: OpenAlex Works search (uses free key when configured, polite attempt otherwise). */
async function queryOpenAlex(query, yearFrom, openAccessOnly, maxResults, { env, signal, fetchFn }) {
  const params = new URLSearchParams({
    search: query,
    'per-page': String(Math.min(8, maxResults + 2)),
    select: 'id,title,publication_year,doi,cited_by_count,open_access,primary_location,best_oa_location,authorships,abstract_inverted_index',
  })
  const filters = []
  if (yearFrom) filters.push(`from_publication_date:${yearFrom}-01-01`)
  if (openAccessOnly) filters.push('is_oa:true')
  if (filters.length) params.set('filter', filters.join(','))
  if (env?.OPENALEX_API_KEY) params.set('api_key', env.OPENALEX_API_KEY)
  const res = await fetchFn(`https://api.openalex.org/works?${params}`, {
    headers: { 'User-Agent': UA, Accept: 'application/json' },
    signal: withTimeout(signal, 6500),
  })
  if (!res.ok) throw new Error(`openalex HTTP ${res.status}`)
  const data = await res.json()
  return (data?.results ?? []).map(w => {
    const doi = normalizeDoi(w.doi)
    const oaUrl = w.best_oa_location?.pdf_url || w.open_access?.oa_url || w.best_oa_location?.landing_page_url || ''
    const url = oaUrl || w.primary_location?.landing_page_url || (doi ? `https://doi.org/${doi}` : w.id)
    const authors = (w.authorships ?? []).slice(0, 4).map(a => a?.author?.display_name).filter(Boolean).join(', ')
    return {
      title: cleanText(w.title, 260),
      authors: cleanText(authors, 180),
      year: Number.isInteger(w.publication_year) ? w.publication_year : undefined,
      venue: cleanText(w.primary_location?.source?.display_name, 120),
      doi: doi || undefined,
      abstract: decodeOpenAlexAbstract(w.abstract_inverted_index),
      url,
      oaUrl: oaUrl && validatePublicUrl(oaUrl).ok ? oaUrl : undefined,
      citations: Number.isInteger(w.cited_by_count) ? w.cited_by_count : undefined,
      provider: 'openalex',
    }
  }).filter(p => p.title && p.url)
}

/** Resolve a DOI to a legal Open-Access PDF or landing URL via Unpaywall (zero-key) / OpenAlex single-DOI (unlimited free). */
export async function resolveOpenAccessByDoi(doi, { signal, fetchFn = fetch } = {}) {
  const cleanDoi = normalizeDoi(doi)
  if (!cleanDoi) return null
  // 1. Unpaywall (100k/day free with email)
  try {
    const res = await fetchFn(`https://api.unpaywall.org/v2/${encodeURIComponent(cleanDoi)}?email=${encodeURIComponent(UNPAYWALL_EMAIL)}`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: withTimeout(signal, 4500),
    })
    if (res.ok) {
      const data = await res.json()
      const best = data?.best_oa_location
      const pdf = best?.url_for_pdf || data?.oa_locations?.find(l => l?.url_for_pdf)?.url_for_pdf
      const landing = best?.url_for_landing_page || best?.url
      const chosen = pdf || landing
      if (chosen && validatePublicUrl(chosen).ok) {
        return { oaUrl: chosen, isPdf: Boolean(pdf), hostType: best?.host_type || 'open_access' }
      }
    }
  } catch {}
  // 2. OpenAlex single-DOI lookup (free unlimited even without key)
  try {
    const res = await fetchFn(`https://api.openalex.org/works/https://doi.org/${encodeURIComponent(cleanDoi)}?select=open_access,best_oa_location`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: withTimeout(signal, 4500),
    })
    if (res.ok) {
      const data = await res.json()
      const pdf = data?.best_oa_location?.pdf_url
      const oa = pdf || data?.open_access?.oa_url || data?.best_oa_location?.landing_page_url
      if (oa && validatePublicUrl(oa).ok) {
        return { oaUrl: oa, isPdf: Boolean(pdf || /\.pdf(?:$|\?)/i.test(oa)), hostType: 'openalex_oa' }
      }
    }
  } catch {}
  return null
}

/**
 * Search open academic indexes, deduplicate by DOI/title, and resolve legal OA PDF URLs.
 */
export async function academicSearch(params, ctx = {}) {
  const query = typeof params?.query === 'string' ? params.query.trim().slice(0, 300) : ''
  if (query.length < 2) {
    return { ok: false, query, error: '学术检索关键词过短。', papers: [], triedSources: [] }
  }
  const yearFrom = Number.isInteger(params?.year_from ?? params?.yearFrom)
    ? Math.max(1900, Math.min(2030, Number(params.year_from ?? params.yearFrom)))
    : undefined
  const openAccessOnly = Boolean(params?.open_access_only ?? params?.openAccessOnly)
  const maxResults = Math.max(1, Math.min(10, Number(params?.max_results ?? params?.maxResults) || 6))
  const fetchFn = ctx.fetchFn ?? fetch
  const env = ctx.env ?? {}
  const signal = ctx.signal

  const tasks = [
    ['europepmc', queryEuropePmc(query, yearFrom, maxResults, { signal, fetchFn })],
    ['openaire', queryOpenAire(query, yearFrom, maxResults, { signal, fetchFn })],
    ['arxiv', queryArxiv(query, yearFrom, maxResults, { signal, fetchFn })],
    ['openalex', queryOpenAlex(query, yearFrom, openAccessOnly, maxResults, { env, signal, fetchFn })],
    ['anysearch_academic', queryAnySearchAcademic(query, maxResults, { env, signal, fetchFn })],
  ]

  const settled = await Promise.allSettled(tasks.map(([, p]) => p))
  const triedSources = tasks.map(([name]) => name)
  const errors = []
  const merged = new Map()

  for (let i = 0; i < settled.length; i++) {
    const name = tasks[i][0]
    const outcome = settled[i]
    if (outcome.status === 'rejected') {
      errors.push(`${name}: ${outcome.reason?.message || outcome.reason}`)
      continue
    }
    for (const paper of outcome.value) {
      const key = paper.doi ? `doi:${paper.doi}` : `title:${normalizeTitleKey(paper.title)}`
      if (!key || key === 'title:') continue
      const existing = merged.get(key)
      if (!existing) {
        merged.set(key, {
          ...paper,
          providers: [paper.provider],
        })
      } else {
        if (!existing.providers.includes(paper.provider)) existing.providers.push(paper.provider)
        if (!existing.doi && paper.doi) existing.doi = paper.doi
        if (!existing.pmcid && paper.pmcid) existing.pmcid = paper.pmcid
        if (!existing.arxivId && paper.arxivId) existing.arxivId = paper.arxivId
        if (!existing.oaUrl && paper.oaUrl) existing.oaUrl = paper.oaUrl
        if ((paper.abstract?.length || 0) > (existing.abstract?.length || 0)) existing.abstract = paper.abstract
        if (!existing.authors && paper.authors) existing.authors = paper.authors
        if (!existing.venue && paper.venue) existing.venue = paper.venue
        if (!existing.year && paper.year) existing.year = paper.year
        if ((paper.citations ?? -1) > (existing.citations ?? -1)) existing.citations = paper.citations
      }
    }
  }

  let papers = [...merged.values()]

  // Resolve legal OA links for top hits with a DOI but no oaUrl yet (bounded to 3 concurrent lookups)
  const needOa = papers.filter(p => !p.oaUrl && !p.pmcid && p.doi).slice(0, 3)
  if (needOa.length && !signal?.aborted) {
    const oaResolved = await Promise.allSettled(
      needOa.map(p => resolveOpenAccessByDoi(p.doi, { signal, fetchFn })),
    )
    for (let i = 0; i < needOa.length; i++) {
      const out = oaResolved[i]
      if (out.status === 'fulfilled' && out.value?.oaUrl) {
        needOa[i].oaUrl = out.value.oaUrl
      }
    }
  }

  // Score: prioritize lexical relevance in title/abstract first, then readable OA full-text/PDF + citations
  const queryTerms = query.toLowerCase().split(/[\s,.;:()\[\]'"/+-]+/)
    .filter(t => t.length >= 2 && !/^(?:the|and|for|with|from|into|of|in|on|to|by|a|an|is|are|as|at)$/.test(t))
  const relevanceOf = p => {
    if (!queryTerms.length) return 1
    const titleLow = (p.title || '').toLowerCase()
    const absLow = (p.abstract || '').toLowerCase()
    let hits = 0
    for (const term of queryTerms) {
      if (titleLow.includes(term)) hits += 2.5
      else if (absLow.includes(term)) hits += 1
    }
    return hits / (queryTerms.length * 2.5)
  }

  papers = papers.filter(p => !queryTerms.length || relevanceOf(p) > 0.12)
  papers.sort((a, b) => {
    const score = p => {
      const rel = relevanceOf(p)
      let s = rel * 120
      if (p.pmcid) s += 30 // guaranteed fast JATS XML full text
      else if (p.arxivId) s += 26 // guaranteed HTML/PDF full text
      else if (p.oaUrl) s += 20
      if (p.abstract && p.abstract.length > 100) s += 14
      s += p.providers.length * 10
      if (p.citations) s += Math.min(20, Math.floor(Math.log10(p.citations + 1) * 8))
      if (p.year && p.year >= 2018) s += 4
      return s
    }
    return score(b) - score(a)
  })

  if (openAccessOnly) {
    const oaOnly = papers.filter(p => p.pmcid || p.arxivId || p.oaUrl)
    if (oaOnly.length) papers = oaOnly
  }

  const finalPapers = papers.slice(0, maxResults).map(p => {
    const readableUrl = p.pmcid
      ? `https://pmc.ncbi.nlm.nih.gov/articles/${p.pmcid}/`
      : p.arxivId
        ? `https://arxiv.org/html/${p.arxivId}`
        : p.oaUrl || p.url
    const canonical = canonicalizeUrl(readableUrl)
    const accessStatus = p.pmcid
      ? 'open_access_fulltext'
      : (p.arxivId || p.oaUrl)
        ? 'open_access_pdf'
        : p.abstract
          ? 'abstract_only'
          : 'metadata_only'
    return {
      title: p.title,
      authors: p.authors || undefined,
      year: p.year,
      venue: p.venue || undefined,
      doi: p.doi,
      pmcid: p.pmcid,
      url: canonical,
      domain: domainOf(canonical),
      oaUrl: p.oaUrl ? canonicalizeUrl(p.oaUrl) : undefined,
      citations: p.citations,
      abstract: p.abstract || undefined,
      accessStatus,
      evidenceLevel: p.abstract ? 'abstract' : 'metadata',
      providers: p.providers,
    }
  })

  if (!finalPapers.length) {
    return {
      ok: false,
      query,
      error: errors.length
        ? `学术检索引擎未返回结果（${errors.slice(0, 3).join('; ')}）。建议改用英文专业术语再试或配合 web_search。`
        : '未检索到匹配论文，建议调整中英文专业关键词。',
      papers: [],
      triedSources,
    }
  }

  return {
    ok: true,
    query,
    evidenceNote: '以上为论文书目与摘要（abstract/metadata），不等于已阅读全文。带有 open_access_fulltext / open_access_pdf 的论文可直接调用 web_fetch 阅读实际正文。',
    papers: finalPapers,
    triedSources,
  }
}
