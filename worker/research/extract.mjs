/**
 * Lightweight, zero-bloat content extraction shared between Cloudflare Worker
 * and Node.js MCP runtime. Reuses `parse5` and `saxes` already bundled in Lumen.
 *
 * Supports:
 * - HTML -> clean Markdown (Defuddle/Readability-inspired main-content scoring
 *   that protects technical documentation code blocks, tables, and KaTeX/MathML)
 * - Europe PMC JATS XML -> structured Markdown
 * - PDF -> Markdown via Cloudflare Workers AI `env.AI.toMarkdown()` when bound
 * - Long-document windowed pagination (`startChar`, `maxChars`)
 */
import { parse as parseHtml } from 'parse5'
import { SaxesParser } from 'saxes'

const DROP_TAGS = new Set([
  'script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed',
  'canvas', 'audio', 'video', 'source', 'track', 'input', 'button', 'select',
  'textarea', 'fieldset', 'form', 'dialog', 'menu', 'nav', 'svg', 'math',
])

const BOILERPLATE_RE = /(?:^|[\s_-])(?:nav|navbar|topbar|sidebar|aside|footer|masthead|breadcrumb|cookie|consent|banner|popup|modal|advert|ad-slot|adsbox|sponsor|promo|social|share|sharing|related|recommend|comment|comments|disqus|newsletter|subscribe|signup|toolbar|pagination|pager|toc|table-of-contents|mw-jump-link|mw-editsection|catlinks|printfooter|siteSub|jump-to-nav|vector-header|vector-column-start|vector-column-end|vector-page-toolbar)(?:$|[\s_-])/i
const KEEP_HINT_RE = /(?:^|[\s_-])(?:article|content|main|post|entry|story|markdown|prose|doc|docs|documentation|paper|abstract|mw-parser-output|body-content|rich_media_content)(?:$|[\s_-])/i

function getAttr(node, name) {
  return node?.attrs?.find(a => a.name === name)?.value
}

function textOf(node) {
  if (!node) return ''
  if (node.nodeName === '#text') return node.value ?? ''
  if (!node.childNodes?.length) return ''
  let out = ''
  for (const child of node.childNodes) out += textOf(child)
  return out
}

function isHidden(node) {
  if (getAttr(node, 'hidden') !== undefined) return true
  if (getAttr(node, 'aria-hidden') === 'true') return true
  const style = getAttr(node, 'style')
  if (style && /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(style)) return true
  return false
}

function isBoilerplate(node) {
  const tag = node.tagName
  if (tag === 'nav' || tag === 'footer' || tag === 'aside') return true
  const role = (getAttr(node, 'role') || '').toLowerCase()
  if (role === 'navigation' || role === 'banner' || role === 'contentinfo' || role === 'complementary' || role === 'search') {
    return true
  }
  const idClass = `${getAttr(node, 'id') || ''} ${getAttr(node, 'class') || ''}`.trim()
  if (!idClass) return false
  if (KEEP_HINT_RE.test(idClass)) return false
  return BOILERPLATE_RE.test(idClass)
}

function findMeta(doc) {
  const meta = { title: '', author: '', publishedAt: '', description: '', canonical: '' }
  function walk(node, depth = 0) {
    if (!node || depth > 40) return
    const tag = node.tagName
    if (tag === 'title' && !meta.title) {
      meta.title = textOf(node).replace(/\s+/g, ' ').trim()
    } else if (tag === 'meta') {
      const name = (getAttr(node, 'name') || getAttr(node, 'property') || '').toLowerCase()
      const content = (getAttr(node, 'content') || '').trim()
      if (!content) return
      if ((name === 'og:title' || name === 'twitter:title' || name === 'citation_title') && content.length > 2) {
        if (!meta.title || name === 'citation_title') meta.title = content
      } else if ((name === 'author' || name === 'article:author' || name === 'citation_author') && !meta.author) {
        meta.author = content
      } else if ((name === 'article:published_time' || name === 'date' || name === 'pubdate' || name === 'citation_publication_date' || name === 'dc.date') && !meta.publishedAt) {
        meta.publishedAt = content
      } else if ((name === 'description' || name === 'og:description') && !meta.description) {
        meta.description = content
      }
    } else if (tag === 'link' && (getAttr(node, 'rel') || '').toLowerCase() === 'canonical' && !meta.canonical) {
      meta.canonical = (getAttr(node, 'href') || '').trim()
    }
    if (tag === 'body') return // metadata lives in <head>
    for (const child of node.childNodes ?? []) walk(child, depth + 1)
  }
  walk(doc)
  return meta
}

function resolveHref(href, baseUrl) {
  if (!href) return ''
  const trimmed = href.trim()
  if (!trimmed || trimmed.startsWith('#') || /^(?:javascript|data|vbscript|mailto):/i.test(trimmed)) return ''
  try {
    const resolved = new URL(trimmed, baseUrl)
    return resolved.protocol === 'http:' || resolved.protocol === 'https:' ? resolved.href : ''
  } catch {
    return ''
  }
}

function measureNode(node, depth = 0) {
  if (!node || depth > 80) return { textLen: 0, linkLen: 0, blocks: 0 }
  if (node.nodeName === '#text') {
    const len = node.value.replace(/\s+/g, ' ').trim().length
    return { textLen: len, linkLen: 0, blocks: 0 }
  }
  const tag = node.tagName
  if (!tag || DROP_TAGS.has(tag) || isHidden(node) || isBoilerplate(node)) {
    return { textLen: 0, linkLen: 0, blocks: 0 }
  }
  let textLen = 0, linkLen = 0, blocks = 0
  if (tag === 'p' || tag === 'pre' || tag === 'table' || tag === 'blockquote' || tag === 'li') blocks += 1
  for (const child of node.childNodes ?? []) {
    const m = measureNode(child, depth + 1)
    textLen += m.textLen
    linkLen += tag === 'a' ? m.textLen : m.linkLen
    blocks += m.blocks
  }
  return { textLen, linkLen, blocks }
}

function selectContentRoot(body) {
  if (!body) return null
  const candidates = []
  function collect(node, depth = 0) {
    if (!node || depth > 40) return
    const tag = node.tagName
    if (!tag || DROP_TAGS.has(tag) || isHidden(node) || isBoilerplate(node)) return
    const idClass = `${getAttr(node, 'id') || ''} ${getAttr(node, 'class') || ''}`
    const role = (getAttr(node, 'role') || '').toLowerCase()
    const isSemantic = tag === 'article' || tag === 'main' || role === 'main' || KEEP_HINT_RE.test(idClass)
    if (isSemantic || tag === 'section' || tag === 'div') {
      const m = measureNode(node)
      if (m.textLen >= 180) {
        const linkDensity = m.linkLen / Math.max(1, m.textLen)
        let score = m.textLen * (1 - Math.min(0.85, linkDensity * 0.9)) + m.blocks * 40
        if (tag === 'article') score *= 1.45
        else if (tag === 'main' || role === 'main') score *= 1.35
        else if (KEEP_HINT_RE.test(idClass)) score *= 1.25
        // Penalize deeply nested huge wrappers only slightly so full multi-section docs survive (Defuddle style)
        if (depth <= 2) score *= 0.85
        candidates.push({ node, score, textLen: m.textLen, isSemantic })
      }
    }
    for (const child of node.childNodes ?? []) collect(child, depth + 1)
  }
  collect(body)
  if (!candidates.length) return body

  const bodyMetrics = measureNode(body)
  candidates.sort((a, b) => b.score - a.score)
  const best = candidates[0]
  // Defuddle-inspired safeguard: if the chosen candidate drops >65% of substantial body text
  // (common on multi-section technical docs or specs), fall back to body with boilerplate stripped.
  if (bodyMetrics.textLen > 1200 && best.textLen < bodyMetrics.textLen * 0.35) {
    return body
  }
  return best.node
}

function findTexAnnotation(node, depth = 0) {
  if (!node || depth > 12) return ''
  if (node.tagName === 'annotation' && /tex/i.test(getAttr(node, 'encoding') || '')) {
    return textOf(node).trim()
  }
  for (const child of node.childNodes ?? []) {
    const found = findTexAnnotation(child, depth + 1)
    if (found) return found
  }
  return ''
}

function renderTable(tableNode, baseUrl, renderInline) {
  const rows = []
  function walk(node) {
    if (!node) return
    if (node.tagName === 'tr') {
      const cells = []
      for (const child of node.childNodes ?? []) {
        if (child.tagName === 'td' || child.tagName === 'th') {
          const text = renderInline(child).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()
          cells.push(text)
        }
      }
      if (cells.length) rows.push(cells)
      return
    }
    for (const child of node.childNodes ?? []) walk(child)
  }
  walk(tableNode)
  if (!rows.length) return ''
  const cols = Math.max(...rows.map(r => r.length))
  if (cols === 0 || cols > 20) {
    return '\n\n' + rows.map(r => r.join(' | ')).join('\n') + '\n\n'
  }
  const pad = row => Array.from({ length: cols }, (_, i) => row[i] ?? '')
  const head = pad(rows[0])
  const sep = Array.from({ length: cols }, () => '---')
  const body = rows.slice(1).map(pad)
  const lines = [
    '| ' + head.join(' | ') + ' |',
    '| ' + sep.join(' | ') + ' |',
    ...body.map(r => '| ' + r.join(' | ') + ' |'),
  ]
  return '\n\n' + lines.join('\n') + '\n\n'
}

/**
 * Convert raw HTML into clean, readable Markdown while preserving headings,
 * lists, tables, code blocks, links, and LaTeX math annotations.
 */
export function htmlToMarkdown(html, baseUrl = 'https://example.com') {
  const source = typeof html === 'string' ? html : ''
  if (!source.trim()) {
    return { title: '', author: '', publishedAt: '', description: '', markdown: '', wordCount: 0, isLikelyJsShell: true }
  }
  const doc = parseHtml(source)
  const meta = findMeta(doc)
  const htmlNode = doc.childNodes?.find(n => n.tagName === 'html')
  const body = htmlNode?.childNodes?.find(n => n.tagName === 'body') ?? doc
  const root = selectContentRoot(body)

  const codeBlocks = []
  function render(node, depth = 0, listCtx = null) {
    if (!node || depth > 100) return ''
    if (node.nodeName === '#text') {
      return node.value.replace(/\s+/g, ' ')
    }
    const tag = node.tagName
    if (!tag || isHidden(node)) return ''
    if (tag === 'math') {
      const tex = findTexAnnotation(node)
      return tex ? (getAttr(node, 'display') === 'block' ? `\n\n$$\n${tex}\n$$\n\n` : `$${tex}$`) : textOf(node).trim()
    }
    if (DROP_TAGS.has(tag)) return ''
    if (node !== root && isBoilerplate(node)) return ''

    // KaTeX span preservation (Defuddle-style)
    const cls = getAttr(node, 'class') || ''
    if (cls.includes('katex')) {
      const tex = findTexAnnotation(node)
      if (tex) return cls.includes('katex-display') ? `\n\n$$\n${tex}\n$$\n\n` : `$${tex}$`
    }

    if (tag === 'br') return '\n'
    if (tag === 'hr') return '\n\n---\n\n'
    if (tag === 'img') {
      const alt = (getAttr(node, 'alt') || '').trim()
      return alt && alt.length > 2 ? `[图片：${alt}]` : ''
    }
    if (tag === 'pre') {
      const codeChild = node.childNodes?.find(c => c.tagName === 'code')
      const langClass = getAttr(codeChild || node, 'class') || ''
      const lang = /(?:language-|lang-)([\w+-]+)/i.exec(langClass)?.[1] || ''
      const code = textOf(codeChild || node).replace(/^\n+|\n+$/g, '')
      if (!code.trim()) return ''
      const fence = code.includes('```') ? '~~~~' : '```'
      const idx = codeBlocks.push(`${fence}${lang}\n${code}\n${fence}`) - 1
      return `\n\n\u0000CODE${idx}\u0000\n\n`
    }
    if (tag === 'code') {
      const text = textOf(node).replace(/\s+/g, ' ').trim()
      return text ? (text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``) : ''
    }
    if (tag === 'table') {
      return renderTable(node, baseUrl, child => render(child, depth + 1))
    }
    if (tag === 'a') {
      const inner = (node.childNodes ?? []).map(c => render(c, depth + 1, listCtx)).join('').replace(/\s+/g, ' ').trim()
      if (!inner) return ''
      const href = resolveHref(getAttr(node, 'href'), baseUrl)
      if (!href || inner === href) return inner
      // Avoid noisy Wikipedia [edit] or anchor-only fragments
      if (/^\[?(?:edit|编辑|¶|#)\]?$/i.test(inner)) return ''
      return `[${inner}](${href})`
    }
    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag[1])
      const inner = (node.childNodes ?? []).map(c => render(c, depth + 1)).join('').replace(/\s+/g, ' ').trim()
      if (!inner) return ''
      if (!meta.title && level === 1) meta.title = inner
      return `\n\n${'#'.repeat(level)} ${inner}\n\n`
    }
    if (tag === 'ul' || tag === 'ol') {
      const items = []
      let idx = 0
      for (const child of node.childNodes ?? []) {
        if (child.tagName === 'li') {
          idx += 1
          const inner = (child.childNodes ?? []).map(c => render(c, depth + 1, { type: tag })).join('').trim()
          if (!inner) continue
          const prefix = tag === 'ol' ? `${idx}. ` : '- '
          items.push(prefix + inner.replace(/\n{2,}/g, '\n  '))
        }
      }
      return items.length ? `\n\n${items.join('\n')}\n\n` : ''
    }
    if (tag === 'blockquote') {
      const inner = (node.childNodes ?? []).map(c => render(c, depth + 1)).join('').trim()
      if (!inner) return ''
      return '\n\n' + inner.split('\n').map(line => `> ${line}`).join('\n') + '\n\n'
    }
    if (tag === 'strong' || tag === 'b') {
      const inner = (node.childNodes ?? []).map(c => render(c, depth + 1, listCtx)).join('').trim()
      return inner ? ` **${inner}** ` : ''
    }
    if (tag === 'em' || tag === 'i') {
      const inner = (node.childNodes ?? []).map(c => render(c, depth + 1, listCtx)).join('').trim()
      return inner ? ` *${inner}* ` : ''
    }

    const inner = (node.childNodes ?? []).map(c => render(c, depth + 1, listCtx)).join('')
    if (['p', 'div', 'section', 'article', 'main', 'figure', 'figcaption', 'dt', 'dd', 'header'].includes(tag)) {
      const trimmed = inner.trim()
      return trimmed ? `\n\n${trimmed}\n\n` : ''
    }
    return inner
  }

  let md = render(root)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  md = md.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeBlocks[Number(idx)] ?? '')

  // Count words (Latin words + CJK characters)
  const cjkCount = (md.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length
  const latinWords = (md.replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ').match(/[A-Za-z0-9_]+/g) || []).length
  const wordCount = cjkCount + latinWords

  // DeerFlow-style JS-only SPA shell detection
  const hasAppRoot = /id=["'](?:root|app|__next|__nuxt)["']/i.test(source)
  const hasEnableJs = /enable javascript|requires javascript|javascript is required|请开启\s*javascript/i.test(source)
  const isLikelyJsShell = (wordCount < 60 && (hasAppRoot || hasEnableJs || source.length > 4000)) || wordCount < 25

  return {
    title: meta.title,
    author: meta.author,
    publishedAt: meta.publishedAt,
    description: meta.description,
    canonical: meta.canonical,
    markdown: md,
    wordCount,
    isLikelyJsShell,
  }
}

/**
 * Convert Europe PMC / PMC JATS full-text XML into clean, section-headed Markdown.
 */
export function jatsXmlToMarkdown(xmlSource) {
  const parser = new SaxesParser()
  parser.ENTITIES.nbsp = '\u00a0'
  const stack = []
  let title = ''
  const parts = []
  let inFront = false
  let inTitle = false
  let inAbstract = false
  let inBody = false
  let inSecTitle = false
  let inRefList = false
  let secDepth = 0
  let buf = ''

  const flushBuf = (prefix = '', suffix = '\n\n') => {
    const clean = buf.replace(/\s+/g, ' ').trim()
    buf = ''
    if (clean) parts.push(`${prefix}${clean}${suffix}`)
  }

  parser.on('opentag', node => {
    const name = node.name.split(':').at(-1)
    stack.push(name)
    if (name === 'front') inFront = true
    else if (name === 'article-title' && inFront) { inTitle = true; buf = '' }
    else if (name === 'abstract') { inAbstract = true; parts.push('## Abstract\n\n') }
    else if (name === 'body') { inBody = true }
    else if (name === 'ref-list') { inRefList = true }
    else if (name === 'sec' && (inBody || inAbstract)) { secDepth += 1 }
    else if (name === 'title' && (inBody || inAbstract) && !inRefList) { inSecTitle = true; buf = '' }
    else if (name === 'p' && (inBody || inAbstract) && !inRefList) { buf = '' }
  })

  parser.on('text', text => {
    if (inRefList) return
    const top = stack.at(-1)
    if (top === 'xref' || top === 'sup') return
    if (inTitle || inSecTitle || ((inBody || inAbstract) && stack.includes('p'))) {
      buf += text
    }
  })

  parser.on('closetag', node => {
    const name = node.name.split(':').at(-1)
    if (name === 'article-title' && inTitle) {
      title = buf.replace(/\s+/g, ' ').trim()
      buf = ''
      inTitle = false
    } else if (name === 'front') {
      inFront = false
    } else if (name === 'abstract') {
      inAbstract = false
    } else if (name === 'body') {
      inBody = false
    } else if (name === 'ref-list') {
      inRefList = false
    } else if (name === 'sec' && secDepth > 0) {
      secDepth -= 1
    } else if (name === 'title' && inSecTitle) {
      const level = Math.min(4, Math.max(2, secDepth + 1))
      flushBuf(`${'#'.repeat(level)} `, '\n\n')
      inSecTitle = false
    } else if (name === 'p' && (inBody || inAbstract) && !inRefList) {
      flushBuf('', '\n\n')
    }
    stack.pop()
  })

  try {
    parser.write(xmlSource).close()
  } catch {
    // Keep whatever clean sections were parsed before any malformed XML tail.
  }

  const body = parts.join('').replace(/\n{3,}/g, '\n\n').trim()
  const markdown = title ? `# ${title}\n\n${body}` : body
  return { title, markdown }
}

/**
 * Extract Markdown from a PDF ArrayBuffer via Cloudflare Workers AI `env.AI.toMarkdown()`,
 * which is free for PDF/HTML/DOCX and runs outside the Worker CPU budget.
 */
export async function extractPdfViaWorkersAi(arrayBuffer, filename, env) {
  if (!env?.AI || typeof env.AI.toMarkdown !== 'function') return null
  try {
    const blob = new Blob([arrayBuffer], { type: 'application/pdf' })
    const result = await env.AI.toMarkdown([{ name: filename || 'document.pdf', blob }])
    const item = Array.isArray(result) ? result[0] : result
    if (item?.format === 'markdown' && typeof item.data === 'string' && item.data.trim().length > 40) {
      return item.data.trim()
    }
  } catch {
    // Fall through to remote PDF reader fallback.
  }
  return null
}

/**
 * Window a long document cleanly at paragraph/line boundaries so models can
 * read arbitrarily long technical articles or papers in sequential chunks.
 */
export function sliceDocumentWindow(text, startChar = 0, maxChars = 12000) {
  const full = typeof text === 'string' ? text.trim() : ''
  const totalChars = full.length
  const safeMax = Math.max(1000, Math.min(24000, Number(maxChars) || 12000))
  const safeStart = Math.max(0, Math.min(totalChars, Number(startChar) || 0))
  if (safeStart >= totalChars) {
    return {
      excerpt: '',
      startChar: safeStart,
      endChar: totalChars,
      totalChars,
      hasMore: false,
      nextStartChar: null,
      coverage: totalChars === 0 ? 'empty' : 'full_text',
    }
  }
  let end = Math.min(totalChars, safeStart + safeMax)
  if (end < totalChars) {
    // Prefer breaking at a paragraph boundary near the end of the window.
    const paragraphBreak = full.lastIndexOf('\n\n', end)
    if (paragraphBreak > safeStart + safeMax * 0.7) {
      end = paragraphBreak
    } else {
      const lineBreak = full.lastIndexOf('\n', end)
      if (lineBreak > safeStart + safeMax * 0.8) end = lineBreak
    }
  }
  const excerpt = full.slice(safeStart, end).trim()
  const hasMore = end < totalChars
  const coverage = safeStart === 0 && !hasMore ? 'full_text' : 'partial_text'
  return {
    excerpt,
    startChar: safeStart,
    endChar: end,
    totalChars,
    hasMore,
    nextStartChar: hasMore ? end : null,
    coverage,
  }
}
