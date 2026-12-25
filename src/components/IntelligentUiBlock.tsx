import {
  Component,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from 'react'
import '@open-intelligent-ui/react/styles.css'
import '@/styles/iui.css'
import { IntelligentUI } from '@open-intelligent-ui/react'
import type { SurfaceAction } from '@open-intelligent-ui/core'
import type { CheckResult } from '@open-intelligent-ui/core/check'
import type { ThemeName } from '@/lib/store'
import { iuiSchemeForTheme, lumenIuiDesign } from '@/lib/iuiTheme'
import {
  formatSendAction,
  isSafeExternalUrl,
  iuiLocalStorage,
  readIuiState,
  writeIuiState,
} from '@/lib/iuiStorage'

export interface IntelligentUiBlockProps {
  source: string
  streaming: boolean
  theme?: ThemeName
  storageKey?: string
  canSend?: boolean
  onSend?: (text: string) => void
}

function readDomTheme(): ThemeName {
  if (typeof document === 'undefined') return 'light'
  const raw = document.documentElement.dataset.theme
  if (raw === 'dark' || raw === 'mono' || raw === 'cream') return raw
  return 'light'
}

function useActiveTheme(explicit?: ThemeName): ThemeName {
  const [domTheme, setDomTheme] = useState<ThemeName>(readDomTheme)

  useEffect(() => {
    if (explicit) return
    const root = document.documentElement
    const update = () => setDomTheme(readDomTheme())
    update()
    const observer = new MutationObserver(update)
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [explicit])

  return explicit ?? domTheme
}

function legacyCopy(text: string): boolean {
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const field = document.createElement('textarea')
  field.value = text
  field.setAttribute('readonly', '')
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0'
  document.body.append(field)
  field.select()
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    field.remove()
    previousFocus?.focus({ preventScroll: true })
  }
}

function buildRepairTurnPrompt(diagnostics: string): string {
  return [
    '上一条回答里的 ```iui 交互组件存在标记校验错误。请仅针对该组件输出修复后的版本（放进 ```iui ... ``` 围栏内），不要包含多余解释。',
    '',
    diagnostics,
  ].join('\n')
}

interface ErrorBoundaryProps {
  source: string
  streaming: boolean
  children: ReactNode
}

interface ErrorBoundaryState {
  hasError: boolean
  source: string
}

class IuiErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, source: this.props.source }

  static getDerivedStateFromError(): Partial<ErrorBoundaryState> {
    return { hasError: true }
  }

  static getDerivedStateFromProps(props: ErrorBoundaryProps, state: ErrorBoundaryState): Partial<ErrorBoundaryState> | null {
    if (props.source !== state.source) {
      return { hasError: false, source: props.source }
    }
    return null
  }

  componentDidCatch(_error: Error, _info: ErrorInfo) {
    // Error is rendered as a quiet fallback note; never break the message list.
  }

  render() {
    if (!this.state.hasError) return this.props.children
    if (this.props.streaming) {
      return (
        <div role="status" className="my-2 flex items-center gap-2 rounded-[12px] border border-dashed border-(--separator-strong) bg-field px-3 py-2 text-[12.5px] text-quiet">
          <span className="size-2 animate-pulse rounded-full bg-(--separator-strong)" />
          正在构建交互组件…
        </div>
      )
    }
    return (
      <p className="my-2 rounded-[10px] border border-(--color-edge) bg-field px-3 py-2 text-[12.5px] text-quiet">
        这段交互组件渲染遇到异常，可查看正文说明或重新生成。
      </p>
    )
  }
}

// Track the last announced message so VoiceOver repeats identical confirmations.
let lastStatusText = ''

export function IntelligentUiBlock({
  source,
  streaming,
  theme,
  storageKey,
  canSend = true,
  onSend,
}: IntelligentUiBlockProps) {
  const activeTheme = useActiveTheme(theme)
  const [savedState] = useState<Record<string, unknown> | undefined>(() => readIuiState(storageKey))
  const [statusMessage, setStatusMessage] = useState('')
  const [checkState, setCheckState] = useState<{
    source: string
    result: CheckResult
    repairText: string
  } | null>(null)
  const [repairSent, setRepairSent] = useState(false)
  const statusTimer = useRef<number | undefined>(undefined)
  const lastStateJson = useRef<string | null>(savedState ? JSON.stringify(savedState) : null)
  const seenFirstState = useRef(false)

  const announce = useCallback((message: string) => {
    window.clearTimeout(statusTimer.current)
    const next = message === lastStatusText ? `${message}\u00A0` : message
    lastStatusText = next
    setStatusMessage('')
    requestAnimationFrame(() => setStatusMessage(next))
    statusTimer.current = window.setTimeout(() => setStatusMessage(''), 2200)
  }, [])

  useEffect(() => () => window.clearTimeout(statusTimer.current), [])

  // Reset manual repair flag whenever the markup source changes.
  useEffect(() => {
    setRepairSent(false)
  }, [source])

  // Post-stream static check (lazy-loaded so the catalog never ships on first paint).
  useEffect(() => {
    if (streaming || !source.trim()) return
    let cancelled = false
    void import('@open-intelligent-ui/core/check')
      .then(mod => {
        if (cancelled) return
        const result = mod.checkMarkup(source)
        const repairText = !result.ok ? mod.repairMessage(result) : ''
        setCheckState({ source, result, repairText })
      })
      .catch(() => {
        // Check module failure must not hide a rendered widget.
      })
    return () => {
      cancelled = true
    }
  }, [source, streaming])

  const handleStateChange = useCallback(
    (next: Record<string, unknown>) => {
      if (!storageKey) return
      // Skip initial declaration echo during stream mount so defaults don't overwrite storage.
      if (!seenFirstState.current) {
        seenFirstState.current = true
        if (lastStateJson.current === null) {
          try {
            lastStateJson.current = JSON.stringify(next)
          } catch {}
        }
        return
      }
      if (streaming) return
      try {
        const serialized = JSON.stringify(next)
        if (serialized === lastStateJson.current) return
        lastStateJson.current = serialized
        writeIuiState(storageKey, next)
      } catch {}
    },
    [storageKey, streaming],
  )

  const handleAction = useCallback(
    (action: SurfaceAction): boolean | undefined => {
      if (action.type === 'send') {
        if (!canSend || !onSend) {
          announce('当前正在生成回答，请稍候再操作。')
          return true
        }
        const message = formatSendAction(action.text, action.data)
        if (message) onSend(message)
        return true
      }
      if (action.type === 'copy') {
        const text = typeof action.text === 'string' ? action.text : ''
        if (!text) return true
        const copyAsync = navigator.clipboard?.writeText
          ? navigator.clipboard.writeText(text).then(
              () => true,
              () => legacyCopy(text),
            )
          : Promise.resolve(legacyCopy(text))
        void copyAsync.then(ok => announce(ok ? '已复制到剪贴板' : '复制失败，请手动复制'))
        return true
      }
      if (action.type === 'open') {
        if (!isSafeExternalUrl(action.url)) {
          announce('已拦截不安全链接')
          return true
        }
        window.open(new URL(action.url.trim()).href, '_blank', 'noopener,noreferrer')
        return true
      }
      return undefined
    },
    [announce, canSend, onSend],
  )

  const allowUrl = useCallback(
    (url: string, kind: 'link' | 'media') =>
      kind === 'link' ? isSafeExternalUrl(url) : /^https:/i.test(url.trim()),
    [],
  )

  const currentCheck = !streaming && checkState?.source === source ? checkState : null
  const errorIssues = currentCheck?.result.errors
    ? currentCheck.result.issues.filter(issue => issue.severity === 'error')
    : []

  const design = lumenIuiDesign(activeTheme)
  const scheme = iuiSchemeForTheme(activeTheme)

  return (
    <div className="lumen-iui-host" data-iui-theme={activeTheme} data-iui-streaming={streaming ? 'true' : 'false'}>
      <IuiErrorBoundary source={source} streaming={streaming}>
        <IntelligentUI
          source={source}
          streaming={streaming}
          design={design}
          scheme={scheme}
          storage={storageKey ? iuiLocalStorage : undefined}
          storageKey={storageKey}
          initialState={savedState}
          onAction={handleAction}
          onStateChange={handleStateChange}
          allowUrl={allowUrl}
          locale="zh-CN"
          currency="CNY"
        />
      </IuiErrorBoundary>

      <div
        role="status"
        aria-live="polite"
        className={statusMessage ? 'lumen-iui-status' : 'sr-only'}
      >
        {statusMessage}
      </div>

      {currentCheck && errorIssues.length > 0 ? (
        <details className="lumen-iui-issues">
          <summary>
            检测到 {errorIssues.length} 处交互标记问题
            {currentCheck.result.warnings > 0 ? `（另有 ${currentCheck.result.warnings} 条提醒）` : ''}
          </summary>
          <div className="lumen-iui-issues__body">
            <ul className="lumen-iui-issues__list">
              {errorIssues.slice(0, 8).map((issue, idx) => (
                <li key={`${issue.code}-${issue.line}-${idx}`}>
                  第 {issue.line} 行：{issue.message}
                  {issue.hint ? `（${issue.hint}）` : ''}
                </li>
              ))}
            </ul>
            <div className="lumen-iui-issues__actions">
              <button
                type="button"
                className="lumen-iui-issues__repair"
                disabled={!canSend || !onSend || repairSent}
                onClick={() => {
                  if (!canSend || !onSend || repairSent) return
                  setRepairSent(true)
                  onSend(buildRepairTurnPrompt(currentCheck.repairText))
                }}
              >
                {repairSent ? '已发送修复请求' : '修复组件'}
              </button>
              {!canSend ? (
                <span className="text-[11.5px] text-quiet">等待当前生成结束后可修复</span>
              ) : null}
            </div>
            <details className="lumen-iui-issues__raw">
              <summary>查看原始标记</summary>
              <pre>
                <code>{source}</code>
              </pre>
            </details>
          </div>
        </details>
      ) : null}
    </div>
  )
}
