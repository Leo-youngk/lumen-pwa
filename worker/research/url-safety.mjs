/**
 * URL validation (SSRF guard), canonicalization, source classification, and
 * bot-wall / paywall detection shared by Cloudflare Worker and Node MCP tools.
 */

const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id', 'utm_name',
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'msclkid', 'yclid', 'mc_cid', 'mc_eid',
  'spm', 'from', 'isappinstalled', 'vd_source', 'share_source', 'share_medium', 'share_plat',
  '_hsenc', '_hsmi', 'igshid', 'si', 'feature', 'ref_src', 'ref_url',
])

function parseIpv4(host) {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const nums = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const value = Number(part)
    if (value < 0 || value > 255) return null
    nums.push(value)
  }
  return nums
}

function isPrivateIpv4(nums) {
  const [a, b] = nums
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT RFC 6598
  if (a === 198 && (b === 18 || b === 19)) return true // Benchmark / fake-IP (e.g. mihomo 198.18.x.x)
  if (a >= 224) return true // Multicast / reserved
  return false
}

function isPrivateHost(hostname) {
  const raw = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!raw) return true
  if (raw === 'localhost' || raw.endsWith('.localhost') || raw.endsWith('.local') || raw.endsWith('.internal') || raw.endsWith('.home.arpa')) {
    return true
  }
  // Reject integer / hex / octal IPv4 obfuscations like http://2130706433 or http://0x7f000001
  if (/^(?:0x[\da-f]+|\d+)$/i.test(raw)) return true
  if (/^0\d+\./.test(raw)) return true

  const ipv4 = parseIpv4(raw)
  if (ipv4) return isPrivateIpv4(ipv4)

  // IPv6 private / loopback / link-local / IPv4-mapped
  if (raw.includes(':')) {
    const clean = raw.split('%')[0]
    if (clean === '::' || clean === '::1') return true
    if (/^(?:fc|fd|fe[89ab]|ff)/i.test(clean)) return true
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(clean)
    if (mapped) {
      const nums = parseIpv4(mapped[1])
      if (!nums || isPrivateIpv4(nums)) return true
    }
    const mappedHex = /^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/i.exec(clean)
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16)
      const lo = parseInt(mappedHex[2], 16)
      if (isPrivateIpv4([(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255])) return true
    }
  }
  return false
}

/**
 * Validate that a URL is safe for server-side outbound HTTP(S) fetching.
 * Blocks private networks, loopback, metadata IPs, embedded credentials, and non-HTTP schemes.
 */
export function validatePublicUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return { ok: false, error: 'URL 必须是字符串。' }
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, error: 'URL 格式无效或过长。' }
  }
  let parsed
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: '无法解析该 URL。' }
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: '仅支持 http:// 或 https:// 公开网页链接。' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: '不支持包含账号或密码的链接。' }
  }
  if (isPrivateHost(parsed.hostname)) {
    return { ok: false, error: '禁止访问本机、内网或保留地址。' }
  }
  return { ok: true, url: parsed }
}

/** Canonical form for URL deduplication (strip fragments & tracking parameters). */
export function canonicalizeUrl(rawUrl) {
  const checked = validatePublicUrl(rawUrl)
  if (!checked.ok) return String(rawUrl ?? '').trim()
  const u = new URL(checked.url.href)
  u.hash = ''
  for (const key of [...u.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) u.searchParams.delete(key)
  }
  u.searchParams.sort()
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
    u.pathname = u.pathname.replace(/\/+$/, '')
  }
  return u.href
}

export function domainOf(rawUrl) {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '').toLowerCase()
  } catch {
    return ''
  }
}

const ACADEMIC_DOMAINS = [
  'arxiv.org', 'doi.org', 'pubmed.ncbi.nlm.nih.gov', 'pmc.ncbi.nlm.nih.gov', 'europepmc.org',
  'ncbi.nlm.nih.gov', 'openalex.org', 'openaire.eu', 'semanticscholar.org', 'sciencedirect.com',
  'springer.com', 'link.springer.com', 'nature.com', 'science.org', 'ieee.org', 'ieeexplore.ieee.org',
  'acm.org', 'dl.acm.org', 'wiley.com', 'onlinelibrary.wiley.com', 'tandfonline.com', 'mdpi.com',
  'frontiersin.org', 'plos.org', 'journals.plos.org', 'hal.science', 'zenodo.org', 'biorxiv.org',
  'medrxiv.org', 'ssrn.com', 'jstor.org', 'philpapers.org', 'plato.stanford.edu', 'iep.utm.edu',
  'patents.google.com', 'docs.lib.purdue.edu', 'asmedigitalcollection.asme.org', 'researchgate.net',
]

const OFFICIAL_OR_CODE_DOMAINS = [
  'github.com', 'docs.github.com', 'developer.mozilla.org', 'w3.org', 'ietf.org', 'rfc-editor.org',
  'developers.cloudflare.com', 'openai.com', 'anthropic.com', 'ai.google.dev', 'deepmind.google',
  'huggingface.co', 'pytorch.org', 'python.org', 'nodejs.org', 'react.dev', 'typescriptlang.org',
  'rust-lang.org', 'go.dev', 'kubernetes.io', 'arxiv.org',
]

const NEWS_DOMAINS = [
  'reuters.com', 'apnews.com', 'bbc.com', 'bbc.co.uk', 'nytimes.com', 'theguardian.com',
  'ft.com', 'wsj.com', 'economist.com', 'bloomberg.com', 'techcrunch.com', 'theverge.com',
  'arstechnica.com', 'wired.com', 'technologyreview.com', 'aeon.co', 'psyche.co', 'quantamagazine.org',
  'newyorker.com', 'theatlantic.com', 'caixin.com', 'thepaper.cn', 'xinhuanet.com', 'news.cn',
  '36kr.com', 'ithome.com', 'infoq.cn', 'jiqizhixin.com', 'qbitai.com',
]

/** Classify a URL into a coarse provenance tier for ranking & display. */
export function classifySource(rawUrl, hintKind) {
  if (hintKind === 'academic' || hintKind === 'pdf') return hintKind
  const host = domainOf(rawUrl)
  if (!host) return 'general'
  if (rawUrl.toLowerCase().includes('.pdf') || /\/pdf\//i.test(rawUrl)) return 'pdf'
  if (host.endsWith('.edu') || host.endsWith('.ac.uk') || host.endsWith('.ac.cn') ||
      ACADEMIC_DOMAINS.some(d => host === d || host.endsWith('.' + d))) {
    return 'academic'
  }
  if (host.endsWith('.gov') || host.endsWith('.gov.cn') || host.endsWith('.org') && /wikipedia|wikimedia|wiktionary/.test(host)) {
    return /wikipedia|wikimedia/.test(host) ? 'encyclopedia' : 'official'
  }
  if (OFFICIAL_OR_CODE_DOMAINS.some(d => host === d || host.endsWith('.' + d)) || host.startsWith('docs.')) {
    return 'official'
  }
  if (NEWS_DOMAINS.some(d => host === d || host.endsWith('.' + d))) {
    return 'news'
  }
  return hintKind || 'web'
}

const CHALLENGE_PATTERNS = [
  /\bjust a moment\b/i,
  /enable javascript and cookies to continue/i,
  /checking if the site connection is secure/i,
  /verify you are human/i,
  /attention required!\s*\|\s*cloudflare/i,
  /warning:\s*target url returned error\s*(?:401|403|429|503)/i,
  /access denied\s*[\n—|-].*(?:akamai|cloudfront|cloudflare|incapsula|perimeterx)/i,
  /cf-browser-verification|challenge-platform/i,
  /请完成(?:安全)?验证|百度安全验证|访问过于频繁|人机验证/,
  /you have been blocked/i,
  /bot detection|automated access/i,
]

const PAYWALL_PATTERNS = [
  /subscribe to (?:continue )?read(?:ing)?/i,
  /sign in to (?:read|view) (?:the )?(?:full )?article/i,
  /purchase (?:pdf|access)|buy this article|institutional login/i,
  /already a subscriber\?\s*sign in/i,
  /本文为付费内容|开通会员查看全文|登录后查看全文/,
]

/**
 * Inspect extracted text and HTTP status to detect anti-bot gates, CAPTCHAs,
 * or paywalls so Lumen never treats an access-denied stub as real article prose.
 */
export function detectAccessIssue(text, status = 200) {
  const sample = String(text ?? '').trim()
  const head = sample.slice(0, 1800)
  if (status === 401 || status === 402) {
    return { blocked: true, reason: 'paywalled', message: `目标页面需要登录或付费访问（HTTP ${status}）。` }
  }
  if (status === 403 || status === 429) {
    if (sample.length < 2500 || CHALLENGE_PATTERNS.some(re => re.test(head))) {
      return { blocked: true, reason: status === 429 ? 'rate_limited' : 'blocked', message: `目标站点拒绝直接抓取或触发了访问限制（HTTP ${status}）。` }
    }
  }
  if (sample.length < 3500 && CHALLENGE_PATTERNS.some(re => re.test(head))) {
    return { blocked: true, reason: 'blocked', message: '目标网页触发了站点反爬/人机验证，未读取到真实正文。' }
  }
  if (sample.length < 1800 && PAYWALL_PATTERNS.some(re => re.test(head))) {
    return { blocked: true, reason: 'paywalled', message: '目标页面存在付费墙或登录限制，仅可看到有限预览。' }
  }
  return { blocked: false }
}
