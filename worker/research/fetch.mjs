/**
 * Unified public web page & PDF content reader with SSRF protection,
 * native Markdown negotiation, Europe PMC JATS XML & arXiv HTML fast paths,
 * Workers AI PDF extraction, multi-tier remote reader escalation, honest
 * bot/paywall detection, and paginated reading of long articles.
 */
import { extractPdfViaWorkersAi, htmlToMarkdown, jatsXmlToMarkdown, sliceDocumentWindow } from './extract.mjs'
import { resolveOpenAccessByDoi } from './scholar.mjs'
import { canonicalizeUrl, classifySource, detectAccessIssue, domainOf, validatePublicUrl } from './url-safety.mjs'

const UA = 'Mozilla/5.0 (compatible; LumenPWA/1.0; +https://github.com/Leo-youngk/lumen-pwa)'
const MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024 // 10 MiB safety cap for CF Worker 128 MB RAM
const MAX_HTML_CHARS = 1_500_000

function withTimeout(signal, ms) {
  const timeout = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

/** Follow up to 4 redirects while re-validating every hop against SSRF rules. */
async function safeFetch(rawUrl, options, fetchFn, maxHops = 4) {
  let current = rawUrl
  for (let hop = 0; hop <= maxHops; hop++) {
    const check = validatePublicUrl(current)
    if (!check.ok) throw new Error(check.error)
    const res = await fetchFn(check.url.href, { ...options, redirect: 'manual' })
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('Location')
      void res.body?.cancel?.().catch(() => {})
      if (!loc) return { res, finalUrl: check.url.href }
      current = new URL(loc, check.url.href).href
      continue
    }
    return { res, finalUrl: check.url.href }
  }
  throw new Error('目标链接重定向次数过多。')
}

async function readBoundedBytes(res, maxBytes) {
  const declared = Number(res.headers.get('Content-Length') || 0)
  if (declared > maxBytes) {
    void res.body?.cancel?.().catch(() => {})
    throw new Error(`文件体积超过读取上限（${Math.round(declared / 1024 / 1024)} MB）。`)
  }
  if (!res.body) {
    const buf = await res.arrayBuffer()
    if (buf.byteLength > maxBytes) throw new Error('文件体积超过读取上限。')
    return new Uint8Array(buf)
  }
  const reader = res.body.getReader()
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error('文件体积超过读取上限。')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

function decodeHtmlBytes(bytes, contentType) {
  const ctCharset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType || '')?.[1]
  const probe = new TextDecoder('latin1').decode(bytes.subarray(0, 2048))
  const metaCharset = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(probe)?.[1]
  const charset = (ctCharset || metaCharset || 'utf-8').toLowerCase()
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

function isPdfBytes(bytes) {
  return bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d
}

/** Remote reader fallback 1: Parallel MCP `web_fetch` (fast, keyless, clean excerpts). */
async function fetchViaParallel(url, { env, signal, fetchFn }) {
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
      params: { name: 'web_fetch', arguments: { urls: [url] } },
    }),
    signal: withTimeout(signal, 11000),
  })
  if (!res.ok) return null
  const raw = await res.text()
  const trimmed = raw.trim()
  let rpc = null
  if (trimmed.startsWith('{')) rpc = JSON.parse(trimmed)
  else {
    for (const line of trimmed.split(/\r\n|\r|\n/)) {
      if (line.startsWith('data:')) {
        try { rpc = JSON.parse(line.slice(5).trim()) } catch {}
      }
    }
  }
  const text = rpc?.result?.content?.find(c => c?.type === 'text')?.text
  if (!text) return null
  const parsed = JSON.parse(text)
  const item = parsed?.results?.[0]
  const content = item?.full_content || (Array.isArray(item?.excerpts) ? item.excerpts.join('\n\n') : '')
  if (!content || content.trim().length < 80) return null
  if (detectAccessIssue(content, 200).blocked) return null
  return { title: item?.title || '', markdown: content.trim(), extractor: 'parallel_fetch' }
}

/** Remote reader fallback 2: Jina Reader (`r.jina.ai`, handles JS pages & PDFs). */
async function fetchViaJina(url, { env, signal, fetchFn }) {
  const headers = {
    Accept: 'text/plain',
    'X-Return-Format': 'markdown',
    'User-Agent': UA,
  }
  if (env?.JINA_API_KEY) headers.Authorization = `Bearer ${env.JINA_API_KEY}`
  const res = await fetchFn(`https://r.jina.ai/${url}`, {
    headers,
    signal: withTimeout(signal, 16000),
  })
  if (!res.ok) return null
  const text = await res.text()
  if (!text || text.trim().length < 80) return null
  if (detectAccessIssue(text, 200).blocked) return null
  const titleMatch = /^Title:\s*(.+)$/m.exec(text)
  const mdIdx = text.indexOf('Markdown Content:')
  const markdown = (mdIdx >= 0 ? text.slice(mdIdx + 'Markdown Content:'.length) : text).trim()
  if (markdown.length < 80 || detectAccessIssue(markdown, 200).blocked) return null
  return { title: titleMatch?.[1]?.trim() || '', markdown, extractor: 'jina_reader' }
}

/** Remote reader fallback 3: defuddle.md (clean Defuddle hosted HTML->MD). */
async function fetchViaDefuddleMd(url, { signal, fetchFn }) {
  const bare = url.replace(/^https?:\/\//i, '')
  const res = await fetchFn(`https://defuddle.md/${bare}`, {
    headers: { 'User-Agent': UA, Accept: 'text/markdown, text/plain' },
    signal: withTimeout(signal, 10000),
  })
  if (!res.ok) return null
  const text = await res.text()
  if (!text || text.trim().length < 100) return null
  let title = ''
  let body = text
  if (text.startsWith('---')) {
    const endFm = text.indexOf('\n---', 3)
    if (endFm > 0) {
      const fm = text.slice(3, endFm)
      title = /^title:\s*"?([^"\n]+)"?/m.exec(fm)?.[1]?.trim() || ''
      body = text.slice(endFm + 4).trim()
    }
  }
  if (body.length < 80 || detectAccessIssue(body, 200).blocked) return null
  return { title, markdown: body, extractor: 'defuddle_md' }
}

/** Remote reader fallback 4: AnySearch `/v1/extract` (HTML/text only). */
async function fetchViaAnySearchExtract(url, { env, signal, fetchFn }) {
  const headers = { 'Content-Type': 'application/json', 'User-Agent': UA }
  if (env?.ANYSEARCH_API_KEY) headers.Authorization = `Bearer ${env.ANYSEARCH_API_KEY}`
  const res = await fetchFn('https://api.anysearch.com/v1/extract', {
    method: 'POST',
    headers,
    body: JSON.stringify({ url, format: 'markdown' }),
    signal: withTimeout(signal, 10000),
  })
  if (!res.ok) return null
  const data = await res.json().catch(() => null)
  const content = data?.data?.content || data?.content || ''
  if (!content || content.trim().length < 80 || detectAccessIssue(content, 200).blocked) return null
  return { title: data?.data?.title || '', markdown: content.trim(), extractor: 'anysearch_extract' }
}

/** Fast path: Europe PMC JATS XML full text for any PMC article URL. */
async function tryEuropePmcFullText(url, { signal, fetchFn }) {
  const match = /\b(PMC\d{4,12})\b/i.exec(url)
  if (!match) return null
  const pmcid = match[1].toUpperCase()
  try {
    const res = await fetchFn(`https://www.ebi.ac.uk/europepmc/webservices/rest/${pmcid}/fullTextXML`, {
      headers: { 'User-Agent': UA, Accept: 'application/xml, text/xml' },
      signal: withTimeout(signal, 12000),
    })
    if (!res.ok) return null
    const xml = await res.text()
    if (!xml || xml.length < 200) return null
    const parsed = jatsXmlToMarkdown(xml)
    if (parsed.markdown.length > 200) {
      return { title: parsed.title, markdown: parsed.markdown, finalUrl: `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`, extractor: 'europepmc_jats_xml', kind: 'academic' }
    }
  } catch {}
  return null
}

/** Fast path: arXiv HTML (math-preserving) before PDF fallback. */
async function tryArxivHtml(url, { signal, fetchFn }) {
  const match = /arxiv\.org\/(?:abs|pdf|html)\/(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+\/\d{7}(?:v\d+)?)/i.exec(url)
  if (!match) return null
  const id = match[1].replace(/\.pdf$/i, '')
  try {
    const htmlUrl = `https://arxiv.org/html/${id}`
    const { res, finalUrl } = await safeFetch(htmlUrl, {
      headers: { 'User-Agent': UA, Accept: 'text/html' },
      signal: withTimeout(signal, 10000),
    }, fetchFn)
    if (res.ok && /text\/html/i.test(res.headers.get('Content-Type') || '')) {
      const bytes = await readBoundedBytes(res, MAX_DOWNLOAD_BYTES)
      const html = decodeHtmlBytes(bytes, res.headers.get('Content-Type'))
      const parsed = htmlToMarkdown(html.slice(0, MAX_HTML_CHARS), finalUrl)
      if (parsed.markdown.length > 400 && !parsed.isLikelyJsShell) {
        return { title: parsed.title, markdown: parsed.markdown, finalUrl, extractor: 'arxiv_html', kind: 'academic' }
      }
    } else {
      void res.body?.cancel?.().catch(() => {})
    }
  } catch {}
  return null
}

/**
 * Fetch and extract clean Markdown from a public webpage or PDF, supporting
 * chunked pagination (`start_char` / `max_chars`) backed by an optional per-turn cache.
 */
export async function webFetch(params, ctx = {}) {
  const rawUrl = typeof params?.url === 'string' ? params.url.trim() : ''
  const checked = validatePublicUrl(rawUrl)
  if (!checked.ok) {
    return {
      ok: false,
      url: rawUrl,
      accessStatus: 'unavailable',
      error: checked.error,
    }
  }
  const startChar = Math.max(0, Number(params?.start_char ?? params?.startChar) || 0)
  const maxChars = Math.max(1000, Math.min(24000, Number(params?.max_chars ?? params?.maxChars) || 12000))
  const fetchFn = ctx.fetchFn ?? fetch
  const env = ctx.env ?? {}
  const signal = ctx.signal
  const cache = ctx.docCache // optional Map<canonicalUrl, ExtractedDoc>

  let targetUrl = checked.url.href
  const cacheKey = canonicalizeUrl(targetUrl)
  let doc = cache?.get(cacheKey)

  if (!doc) {
    let lastBlockedReason = ''

    // Fast path 1: Europe PMC full-text JATS XML
    if (/pmc\d{4,12}/i.test(targetUrl)) {
      doc = await tryEuropePmcFullText(targetUrl, { signal, fetchFn })
    }

    // Fast path 2: arXiv HTML (clean math & headings)
    if (!doc && /arxiv\.org\/(?:abs|pdf|html)\//i.test(targetUrl)) {
      doc = await tryArxivHtml(targetUrl, { signal, fetchFn })
    }

    // Fast path 3: If DOI URL, check if there's an OA PDF/PMC landing first when publisher blocks
    let doiOaFallback = null
    if (!doc && /^https?:\/\/(?:dx\.)?doi\.org\/10\./i.test(targetUrl)) {
      doiOaFallback = await resolveOpenAccessByDoi(targetUrl, { signal, fetchFn }).catch(() => null)
      if (doiOaFallback?.oaUrl && /pmc\d{4,12}/i.test(doiOaFallback.oaUrl)) {
        doc = await tryEuropePmcFullText(doiOaFallback.oaUrl, { signal, fetchFn })
      }
    }

    // Primary direct fetch (with native Accept: text/markdown negotiation!)
    let isPdfTarget = /\.pdf(?:$|\?)|\/pdf\//i.test(targetUrl)
    if (!doc) {
      try {
        const { res, finalUrl } = await safeFetch(targetUrl, {
          headers: {
            'User-Agent': UA,
            Accept: 'text/markdown, text/html;q=0.9, application/pdf;q=0.8, text/plain;q=0.7',
            'Accept-Language': 'zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7',
          },
          signal: withTimeout(signal, 12000),
        }, fetchFn)

        const ct = (res.headers.get('Content-Type') || '').toLowerCase()
        if (!res.ok) {
          const sample = await res.text().catch(() => '')
          const issue = detectAccessIssue(sample, res.status)
          lastBlockedReason = issue.message || `目标页面返回 HTTP ${res.status}。`
        } else if (ct.includes('text/markdown') || ct.includes('text/plain')) {
          const bytes = await readBoundedBytes(res, MAX_DOWNLOAD_BYTES)
          const text = decodeHtmlBytes(bytes, ct).trim()
          const issue = detectAccessIssue(text, res.status)
          if (!issue.blocked && text.length >= 40) {
            const firstHeading = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() || domainOf(finalUrl)
            doc = { title: firstHeading, markdown: text, finalUrl, extractor: ct.includes('markdown') ? 'native_markdown' : 'plain_text' }
          } else if (issue.blocked) {
            lastBlockedReason = issue.message
          }
        } else if (ct.includes('application/pdf') || isPdfTarget) {
          const bytes = await readBoundedBytes(res, MAX_DOWNLOAD_BYTES)
          if (isPdfBytes(bytes)) {
            isPdfTarget = true
            const aiMd = await extractPdfViaWorkersAi(bytes.buffer, `${domainOf(finalUrl)}.pdf`, env)
            if (aiMd) {
              const title = /^#\s+(.+)$/m.exec(aiMd)?.[1]?.trim() || domainOf(finalUrl)
              doc = { title, markdown: aiMd, finalUrl, extractor: 'workers_ai_pdf', kind: 'pdf' }
            }
          } else {
            // Served HTML instead of PDF (e.g. Cloudflare challenge or viewer shell)
            const html = decodeHtmlBytes(bytes, ct)
            const issue = detectAccessIssue(html, res.status)
            if (issue.blocked) lastBlockedReason = issue.message
            else {
              const parsed = htmlToMarkdown(html.slice(0, MAX_HTML_CHARS), finalUrl)
              if (!parsed.isLikelyJsShell && parsed.markdown.length >= 120) {
                doc = { title: parsed.title, markdown: parsed.markdown, finalUrl, extractor: 'direct_html' }
              }
            }
          }
        } else if (ct.includes('text/html') || ct.includes('application/xhtml')) {
          const bytes = await readBoundedBytes(res, MAX_DOWNLOAD_BYTES)
          const html = decodeHtmlBytes(bytes, ct)
          const parsed = htmlToMarkdown(html.slice(0, MAX_HTML_CHARS), finalUrl)
          const issue = detectAccessIssue(parsed.markdown || html.slice(0, 3000), res.status)
          if (issue.blocked) {
            lastBlockedReason = issue.message
          } else if (!parsed.isLikelyJsShell && parsed.markdown.length >= 120) {
            doc = {
              title: parsed.title,
              author: parsed.author,
              publishedAt: parsed.publishedAt,
              markdown: parsed.markdown,
              finalUrl,
              extractor: 'direct_html',
            }
          }
        } else {
          void res.body?.cancel?.().catch(() => {})
          lastBlockedReason = `暂不支持直接解析该内容类型（${ct || 'unknown'}）。`
        }
      } catch (err) {
        lastBlockedReason = err instanceof Error ? err.message : '直接请求页面失败。'
      }
    }

    // Escalation for PDFs (if Workers AI unavailable) or JS-rendered / static-blocked public pages.
    // Never sends private/intranet URLs (already validated above).
    if (!doc && !signal?.aborted) {
      const fetchTarget = doiOaFallback?.oaUrl || targetUrl
      const escalationChain = isPdfTarget
        ? [
            () => fetchViaJina(fetchTarget, { env, signal, fetchFn }),
            () => fetchViaParallel(fetchTarget, { env, signal, fetchFn }),
          ]
        : [
            () => fetchViaParallel(fetchTarget, { env, signal, fetchFn }),
            () => fetchViaDefuddleMd(fetchTarget, { signal, fetchFn }),
            () => fetchViaJina(fetchTarget, { env, signal, fetchFn }),
            () => fetchViaAnySearchExtract(fetchTarget, { env, signal, fetchFn }),
          ]

      for (const step of escalationChain) {
        if (signal?.aborted) break
        try {
          const result = await step()
          if (result?.markdown && result.markdown.length >= 80) {
            doc = {
              title: result.title || domainOf(fetchTarget),
              markdown: result.markdown,
              finalUrl: fetchTarget,
              extractor: result.extractor,
              kind: isPdfTarget ? 'pdf' : undefined,
            }
            break
          }
        } catch {}
      }
    }

    if (!doc) {
      return {
        ok: false,
        url: canonicalizeUrl(targetUrl),
        domain: domainOf(targetUrl),
        accessStatus: /付费|登录|401|402/.test(lastBlockedReason) ? 'paywalled' : 'blocked',
        error: lastBlockedReason || '无法提取该页面的公开正文（可能存在反爬限制、登录墙或付费墙）。请诚实告知用户并尝试其他公开来源。',
      }
    }

    cache?.set(cacheKey, doc)
  }

  const slice = sliceDocumentWindow(doc.markdown, startChar, maxChars)
  const finalUrl = canonicalizeUrl(doc.finalUrl || targetUrl)
  const kind = classifySource(finalUrl, doc.kind)
  const accessStatus = slice.coverage === 'full_text' ? 'fetched_full' : 'fetched_partial'

  return {
    ok: true,
    url: finalUrl,
    domain: domainOf(finalUrl),
    kind,
    title: doc.title || domainOf(finalUrl),
    author: doc.author || undefined,
    publishedAt: doc.publishedAt || undefined,
    extractor: doc.extractor,
    accessStatus,
    evidenceLevel: slice.coverage,
    totalChars: slice.totalChars,
    startChar: slice.startChar,
    endChar: slice.endChar,
    hasMore: slice.hasMore,
    nextStartChar: slice.nextStartChar,
    content: slice.excerpt,
  }
}
