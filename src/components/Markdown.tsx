import { Suspense, createContext, lazy, memo, useContext, useMemo, useState, type ReactNode } from 'react'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkCjkFriendly from 'remark-cjk-friendly'
import { Streamdown, useIsCodeFenceIncomplete, type StreamdownProps } from 'streamdown'
import { CodeBlock } from './CodeBlock'
import { MathBlock } from './Math'
import { MathErrorBoundary } from './MathErrorBoundary'
import { GenerativeBlock } from './GenerativeBlock'
import { parseUiBlock } from '@/lib/generative'
import { prepareMath } from '@/lib/mathProse'
import { prepareIuiFences } from '@/lib/iuiStorage'
import type { ThemeName } from '@/lib/store'

const IntelligentUiBlock = lazy(() =>
  import('./IntelligentUiBlock').then(module => ({ default: module.IntelligentUiBlock })),
)

interface MarkdownIuiContextValue {
  conversationId?: string
  messageId?: string
  theme?: ThemeName
  canSend?: boolean
  onSend?: (text: string) => void
  messageStreaming: boolean
  fencePrefix: string
}

const MarkdownIuiContext = createContext<MarkdownIuiContextValue>({
  messageStreaming: false,
  fencePrefix: '',
})

function IuiSkeleton() {
  return (
    <div
      role="status"
      className="my-3 flex items-center gap-2 rounded-[15px] border border-dashed border-(--separator-strong) bg-field px-3.5 py-3 text-[12.5px] text-quiet"
    >
      <span className="size-2.5 animate-pulse rounded-full bg-(--separator-strong)" />
      正在加载交互组件…
    </div>
  )
}

const remarkPlugins = [
  remarkCjkFriendly,
  remarkMath,
  [remarkGfm, { singleTilde: false }],
] satisfies StreamdownProps['remarkPlugins']

const rehypePlugins: NonNullable<StreamdownProps['rehypePlugins']> = []

function MarkdownPre({ children }: { children?: ReactNode }) {
  return <>{children}</>
}

/**
 * A `lumen-ui` fence renders in place, inside the same Markdown tree as the
 * surrounding prose. Splitting an answer into several Markdown instances used
 * to lose list/quote context between segments and doubled the paragraph
 * spacing; one tree with a custom block is both simpler and cheaper.
 */
function UiBlock({ body, incomplete }: { body: string; incomplete: boolean }) {
  if (incomplete) {
    return (
      <div
        role="status"
        className="my-3 flex items-center gap-2 rounded-[12px] border border-dashed border-(--separator-strong) px-3 py-2.5 text-[12.5px] text-quiet"
      >
        <span className="size-2.5 animate-pulse rounded-full bg-(--separator-strong)" />
        正在生成组件…
      </div>
    )
  }
  const envelope = parseUiBlock(body)
  if (!envelope) {
    // Invalid or oversized payloads degrade to a short note. The raw JSON is
    // never rendered: it is not readable and it is not the answer.
    return (
      <p className="my-2 rounded-[10px] bg-field px-3 py-2 text-[12.5px] leading-relaxed text-quiet">
        这一段交互内容未能通过校验，已省略。
      </p>
    )
  }
  return (
    <div data-generative-block={envelope.type}>
      <GenerativeBlock envelope={envelope} />
    </div>
  )
}

function IuiFenceBlock({ body, incomplete, blockIndex }: { body: string; incomplete: boolean; blockIndex: number }) {
  const ctx = useContext(MarkdownIuiContext)
  if (blockIndex >= 8) return <p className="text-quiet">本条回答的交互数量已达上限；正文仍可阅读。</p>
  const storageKey = ctx.conversationId && ctx.messageId
    ? `${ctx.conversationId}:${ctx.messageId}:${blockIndex}`
    : undefined
  return (
    <Suspense fallback={<IuiSkeleton />}>
      <IntelligentUiBlock
        key={storageKey ?? blockIndex}
        source={body}
        streaming={incomplete && ctx.messageStreaming}
        theme={ctx.theme}
        storageKey={storageKey}
        canSend={ctx.canSend}
        onSend={ctx.onSend}
      />
    </Suspense>
  )
}

function MarkdownCode({ className, children }: React.ComponentProps<'code'>) {
  const incomplete = useIsCodeFenceIncomplete()
  const { fencePrefix } = useContext(MarkdownIuiContext)
  const text = String(children ?? '').replace(/\n$/, '')
  const classes = className?.split(/\s+/) ?? []
  if (classes.includes('math-display') || classes.includes('math-inline')) {
    return <MathBlock tex={text} display={classes.includes('math-display')} />
  }
  const language = /language-([\w+-]+)/.exec(className ?? '')?.[1]
  if (language === 'lumen-note' && incomplete) return null
  const suffix = fencePrefix && language?.startsWith(fencePrefix) ? language.slice(fencePrefix.length) : ''
  if (/^\d+$/.test(suffix)) {
    return <IuiFenceBlock body={text} incomplete={incomplete} blockIndex={Number(suffix)} />
  }
  if (language === 'lumen-ui') {
    return <UiBlock body={text} incomplete={incomplete} />
  }
  if (language || String(children ?? '').includes('\n')) {
    return <CodeBlock code={text} language={language ?? ''} streaming={incomplete} />
  }
  return <code className="lumen-inline-code">{children}</code>
}

function MarkdownTable({ children }: { children?: ReactNode }) {
  const [copyState, setCopyState] = useState('')
  function copy(event: React.MouseEvent<HTMLButtonElement>) {
    const table = event.currentTarget.closest('.lumen-table-wrap')?.querySelector('table')
    const rows = Array.from(table?.rows ?? [])
    const tsv = rows
      .map(row => Array.from(row.cells, cell => cell.innerText.trim().replace(/[\t\n]+/g, ' ')).join('\t'))
      .join('\n')
    navigator.clipboard.writeText(tsv).then(
      () => {
        setCopyState('已复制')
        window.setTimeout(() => setCopyState(''), 1500)
      },
      () => setCopyState('复制失败'),
    )
  }

  return (
    <div className="lumen-table-wrap">
      <div className="lumen-table__bar">
        <button type="button" onClick={copy} aria-label="复制表格" className="lumen-code__copy">
          {copyState || '复制表格'}
        </button>
      </div>
      <div className="lumen-table__scroll">
        <table>{children}</table>
      </div>
    </div>
  )
}

function MarkdownLink({ href, children, id, ...props }: React.ComponentProps<'a'>) {
  const external = href && !href.startsWith('#')
  return (
    <a
      href={href || undefined}
      id={id}
      aria-describedby={props['aria-describedby']}
      data-footnote-ref={Reflect.get(props, 'data-footnote-ref')}
      data-footnote-backref={Reflect.get(props, 'data-footnote-backref')}
      target={external ? '_blank' : undefined}
      rel={external ? 'noreferrer noopener' : undefined}
      className="lumen-link"
    >
      {children}
    </a>
  )
}

/** Plain text of a React subtree, used to tag headings for the outline. */
function headingText(children: ReactNode): string {
  if (children === null || children === undefined || typeof children === 'boolean') return ''
  if (typeof children === 'string' || typeof children === 'number') return String(children)
  if (Array.isArray(children)) return children.map(headingText).join('')
  if (typeof children === 'object' && 'props' in children) {
    return headingText((children as { props?: { children?: ReactNode } }).props?.children)
  }
  return ''
}

/**
 * Headings carry their text so the outline can find them without relying on
 * generated ids staying in sync while a reply is still streaming.
 */
function makeHeading(level: 1 | 2 | 3 | 4 | 5 | 6) {
  const Tag = `h${level}` as const
  return function Heading({ children }: { children?: ReactNode }) {
    return <Tag data-lumen-heading={headingText(children)}>{children}</Tag>
  }
}

const Heading1 = makeHeading(1)
const Heading2 = makeHeading(2)
const Heading3 = makeHeading(3)
const Heading4 = makeHeading(4)

const components = {
  pre: MarkdownPre,
  code: MarkdownCode,
  table: MarkdownTable,
  a: MarkdownLink,
  strong: 'strong',
  h1: Heading1,
  h2: Heading2,
  h3: Heading3,
  h4: Heading4,
  ul: 'ul',
  ol: 'ol',
  li: 'li',
  blockquote: 'blockquote',
} as StreamdownProps['components']

const urlTransform: NonNullable<StreamdownProps['urlTransform']> = (url, key) =>
  (key === 'href' ? /^(https?:|mailto:|#)/i : /^https?:/i).test(url) ? url : ''

// The same string is often rendered twice in a row (setting a value, then a
// re-render from a parent). Keep one entry so that is free.
let cachedSource = ''
let cachedPrepared = ''

function preparedMath(source: string): string {
  if (source === cachedSource) return cachedPrepared
  const result = prepareMath(source)
  cachedSource = source
  cachedPrepared = result
  return result
}

export const Markdown = memo(function Markdown({
  source,
  streaming,
  paragraphSpacing,
  conversationId,
  messageId,
  theme,
  canSend,
  onSend,
}: {
  source: string
  streaming: boolean
  /** Extra space between blocks, in px. Comes from the reading settings. */
  paragraphSpacing?: number
  conversationId?: string
  messageId?: string
  theme?: ThemeName
  canSend?: boolean
  onSend?: (text: string) => void
}) {
  const prepared = useMemo(() => preparedMath(source), [source])
  const iuiFences = useMemo(() => prepareIuiFences(prepared), [prepared])
  const iuiContext = useMemo<MarkdownIuiContextValue>(() => ({
    conversationId,
    messageId,
    theme,
    canSend,
    onSend,
    messageStreaming: streaming,
    fencePrefix: iuiFences.prefix,
  }), [conversationId, messageId, theme, canSend, onSend, streaming, iuiFences])
  // Keep block-memoized mode across streaming -> completed transitions so Streamdown
  // never unmounts and remounts settled paragraphs, code blocks, math, or IUI widgets.
  // Only fall back to static mode for completed messages containing reference link definitions.
  const hasRefDefs = !streaming && /^\s{0,3}\[[^\n\]]+\]:/m.test(prepared)
  return (
    <div
      className="lumen-prose lumen-prose--chat"
      style={paragraphSpacing ? { ['--prose-gap' as string]: `${paragraphSpacing}px` } : undefined}
    >
      <MarkdownIuiContext.Provider value={iuiContext}>
        <MathErrorBoundary fallback={source}>
          <Streamdown
            mode={hasRefDefs ? 'static' : 'streaming'}
            isAnimating={streaming}
            parseIncompleteMarkdown={streaming}
            normalizeHtmlIndentation={false}
            controls={false}
            className="space-y-0"
            components={components}
            remarkPlugins={remarkPlugins}
            rehypePlugins={rehypePlugins}
            skipHtml
            urlTransform={urlTransform}
          >
            {iuiFences.source}
          </Streamdown>
        </MathErrorBoundary>
      </MarkdownIuiContext.Provider>
    </div>
  )
})
