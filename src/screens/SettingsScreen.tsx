import { useEffect, useRef, useState } from 'react'
import { BarButton, NavigationBar } from '@/components/NavigationBar'
import { List, Row } from '@/components/List'
import { Sheet } from '@/components/Sheet'
import { useLumen } from '@/state/LumenContext'
import { cn } from '@/lib/cn'
import type { ThemeName } from '@/lib/store'
import { MemorySettings } from '@/components/MemorySettings'
import { ProviderSheet } from '@/screens/ProviderSheet'
import { maskKey } from '@/lib/providers'
import { clearNoteCache, noteCacheStats } from '@/lib/readingCache'
import type { ServiceWorkerUpdate } from '@/lib/useServiceWorker'

const THEMES: { value: ThemeName; label: string }[] = [
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
  { value: 'mono', label: '单色' },
  { value: 'cream', label: '米色' },
]

export function SettingsScreen({
  onBack,
  onOpenModels,
  onOpenUsage,
  appUpdate,
  updateBusy = false,
}: {
  onBack: () => void
  onOpenModels: () => void
  onOpenUsage: () => void
  appUpdate?: ServiceWorkerUpdate
  updateBusy?: boolean
}) {
  const { settings, updateSettings, resetSettings, usage, model, modelLabel, modelStatus, refreshModels, providers, activeProvider } =
    useLumen()
  const [themeSheet, setThemeSheet] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [providerSheet, setProviderSheet] = useState(false)
  const [cacheInfo, setCacheInfo] = useState<{ count: number; bytes: number } | null>(null)
  const [cacheMessage, setCacheMessage] = useState('')

  useEffect(() => {
    void noteCacheStats().then(setCacheInfo)
  }, [])

  const themeLabel = THEMES.find(item => item.value === settings.theme)?.label ?? '浅色'

  return (
    <div className="flex h-full min-h-0 flex-col">
      <NavigationBar
        title="设置"
        onBack={onBack}
        trailing={
          <BarButton bold onClick={onBack}>
            完成
          </BarButton>
        }
      />

      <div className="scroll-pane min-h-0 flex-1 overscroll-contain">
        <div className="mx-auto w-full max-w-[720px] px-1 pt-2">
          <div className="px-4">
            <List header="外观">
              <Row icon="sliders" label="主题" value={themeLabel} onClick={() => setThemeSheet(true)} />
              <ToggleRow
                label="紧凑排版"
                detail="减少消息之间的间距"
                checked={settings.compactMode}
                onChange={value => updateSettings({ compactMode: value })}
              />
            </List>

            <List header="阅读" footer="正文字号会影响回答的显示大小。">
              <SliderRow
                label="正文字号"
                value={settings.fontSize}
                min={13}
                max={21}
                step={1}
                unit="px"
                onChange={value => updateSettings({ fontSize: value })}
              />
              <SliderRow
                label="行高"
                value={settings.lineHeight}
                min={1.4}
                max={2.1}
                step={0.05}
                unit=""
                onChange={value => updateSettings({ lineHeight: value })}
              />
            </List>

            <List header="模型与服务">
              <Row
                icon="provider"
                label="模型服务"
                detail={activeProvider
                  ? `${activeProvider.name} · ${maskKey(activeProvider.apiKey) || '缺少 Key'}`
                  : settings.apiBaseUrl.trim() ? '自定义接口' : 'OpenCode Go'}
                value={providers.length ? `${providers.length} 个` : undefined}
                onClick={() => setProviderSheet(true)}
              />
              <Row
                icon="chip"
                tone="blue"
                label="当前模型"
                value={model ? modelLabel(model) : '请选择'}
                onClick={onOpenModels}
              />
              <Row
                icon="refresh"
                label="刷新模型列表"
                onClick={refreshModels}
                detail={modelStatus.state === 'error' ? modelStatus.message : undefined}
              />
            </List>

            <MemorySettings />

            <List header="输入">
              <ToggleRow
                label="电脑端回车发送"
                detail="支持 Shift+回车换行，关闭后用 ⌘/Ctrl+回车发送"
                checked={settings.enterToSend}
                onChange={value => updateSettings({ enterToSend: value })}
              />
            </List>

            <List header="交互式回答（Intelligent UI）" footer="智能选择会在多方案权衡、参数模拟、数据对比等场景流式生成交互组件，代码与简短问答保持纯文本；纯文本模式零提示词注入、零额外 Token。旧版历史组件开关仅用于兼容历史 lumen-ui 消息。">
              <Row
                icon="sliders"
                label="显示模式"
                value={settings.generativeUiMode === 'text-only' ? '纯文本' : settings.generativeUiMode === 'visual-first' ? '优先可视化' : '智能选择'}
                onClick={() => {
                  const next = settings.generativeUiMode === 'auto' ? 'visual-first' : settings.generativeUiMode === 'visual-first' ? 'text-only' : 'auto'
                  updateSettings({ generativeUiMode: next })
                }}
              />
              {['lineChart','barChart','composition','simulator','relationshipGraph','timeline','comparisonTable','quiz','choice','flowchart','checklist','flashcards'].map(name => (
                <ToggleRow
                  key={name}
                  label={name}
                  checked={settings.generativeUiComponents?.[name] !== false}
                  onChange={value => updateSettings({
                    generativeUiComponents: { ...(settings.generativeUiComponents ?? {}), [name]: value },
                  })}
                />
              ))}
            </List>

            <List
              header="用量"
              footer={
                usage.unreported
                  ? `另有 ${usage.unreported} 次请求未返回用量。数据只统计在本设备上。`
                  : '数据只统计在本设备上。'
              }
            >
              <Row icon="usage" tone="teal" label="累计 Token" value={formatTokens(usage.total)} />
              <Row label="输入" value={formatTokens(usage.input)} />
              <Row label="输出" value={formatTokens(usage.output)} />
              <Row icon="usage" label="用量与性能" onClick={onOpenUsage} />
            </List>

            <List
              header="阅读缓存"
              footer={cacheMessage || "缓存只保存模型生成的阅读笔记，不含书籍原文。清缓存不会删除书籍、历史或对话。"}
            >
              <Row
                label="缓存批次"
                value={cacheInfo ? `${cacheInfo.count} 份` : '读取中'}
                detail={cacheInfo ? `约 ${Math.round(cacheInfo.bytes / 1024)} KB · 7 天内可用` : undefined}
              />
              <Row
                label="清空阅读缓存"
                onClick={() => {
                  void clearNoteCache().then(count => {
                    setCacheMessage(`已清理 ${count} 份阅读笔记缓存。`)
                    void noteCacheStats().then(setCacheInfo)
                  })
                }}
              />
            </List>

            <List header="高级" footer="自定义接口通过 Lumen 的 Worker 连接模型服务。">
              <Row
                icon="provider"
                label="自定义接口与 API Key"
                onClick={() => setAdvanced(true)}
                chevron
              />
              <Row icon="sliders" tone="orange" label="恢复默认外观" onClick={resetSettings} />
            </List>

            <List header="应用">
              {appUpdate?.available ? (
                <Row
                  icon="refresh"
                  tone="blue"
                  label="发现新版本"
                  detail={appUpdate.notice || (updateBusy ? '请等待当前回复或导入完成后更新' : '点击立即保存对话并切换到最新版本')}
                  value={appUpdate.updating ? '更新中…' : '立即更新'}
                  onClick={() => {
                    if (!updateBusy && !appUpdate.updating) void appUpdate.applyUpdate()
                  }}
                />
              ) : (
                <Row
                  icon="refresh"
                  label="检查更新"
                  detail={appUpdate?.notice || (appUpdate?.supported ? '检测到新版本后会在顶部显示更新按钮' : '仅正式构建启用离线缓存与更新检测')}
                  value={appUpdate?.checking ? '检查中…' : import.meta.env.VITE_APP_VERSION}
                  onClick={appUpdate?.supported ? () => void appUpdate.checkForUpdate() : undefined}
                  chevron={Boolean(appUpdate?.supported)}
                />
              )}
            </List>

            <p className="px-2 pb-8 text-center text-[12.5px] text-quiet">Lumen · 版本 {import.meta.env.VITE_APP_VERSION}</p>
          </div>
        </div>
      </div>

      <Sheet open={themeSheet} title="主题" onClose={() => setThemeSheet(false)}>
        <div className="-mx-4">
          <List>
            {THEMES.map(item => (
              <Row
                key={item.value}
                label={item.label}
                selected={settings.theme === item.value}
                onClick={() => {
                  updateSettings({ theme: item.value })
                  setThemeSheet(false)
                }}
              />
            ))}
          </List>
        </div>
      </Sheet>

      <AdvancedSheet open={advanced} onClose={() => setAdvanced(false)} onConnected={onOpenModels} />
      <ProviderSheet open={providerSheet} onClose={() => setProviderSheet(false)} />
    </div>
  )
}

function ToggleRow({
  label,
  detail,
  checked,
  onChange,
}: {
  label: string
  detail?: string
  checked: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <label className="flex min-h-[48px] cursor-pointer items-center gap-3 px-4 py-2.5">
      <span className="min-w-0 flex-1">
        <span className="block text-[16px] leading-tight">{label}</span>
        {detail ? <span className="mt-0.5 block text-[13px] leading-tight text-quiet">{detail}</span> : null}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={event => onChange(event.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden="true"
        className={cn(
          'relative h-[31px] w-[51px] shrink-0 rounded-full transition-colors duration-200',
          'bg-(--separator-strong) peer-checked:bg-brand',
          "peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand",
        )}
      >
        <span
          className={cn(
            'absolute top-[2px] left-[2px] size-[27px] rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/25%)]',
            'transition-transform duration-200 ease-(--ease-spring)',
            checked && 'translate-x-[20px] bg-(--color-brand-contrast)',
          )}
        />
      </span>
    </label>
  )
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  unit: string
  onChange: (value: number) => void
}) {
  return (
    <div className="px-4 py-2.5">
      <div className="mb-1 flex items-baseline justify-between">
        <span className="text-[16px]">{label}</span>
        <span className="font-mono text-[13px] text-quiet">
          {step < 1 ? value.toFixed(2) : value}
          {unit}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={event => onChange(Number(event.target.value))}
        aria-label={label}
        className="h-1.5 w-full appearance-none rounded-full bg-(--separator-strong) accent-brand"
      />
    </div>
  )
}

function AdvancedSheet({ open, onClose, onConnected }: { open: boolean; onClose: () => void; onConnected: () => void }) {
  const { settings, connectProvider } = useLumen()
  const [base, setBase] = useState(settings.apiBaseUrl)
  const [key, setKey] = useState(settings.apiKey)
  const [message, setMessage] = useState('')
  const [connecting, setConnecting] = useState(false)
  const showModelsOnDismiss = useRef(false)

  async function save() {
    if (connecting) return
    const apiBaseUrl = base.trim()
    const apiKey = key.trim().replace(/^Bearer\s+/i, '')
    if (apiBaseUrl && (!/^https:\/\//i.test(apiBaseUrl) || !apiKey)) {
      setMessage('请填写以 https:// 开头的地址，以及该服务的 API Key。')
      return
    }
    setMessage('')
    setConnecting(true)
    try {
      await connectProvider(apiBaseUrl, apiKey)
      showModelsOnDismiss.current = true
      onClose()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '无法连接模型服务。')
    } finally {
      setConnecting(false)
    }
  }

  return (
    <Sheet open={open} title="自定义接口" onClose={onClose} onDismissed={() => {
      if (!showModelsOnDismiss.current) return
      showModelsOnDismiss.current = false
      onConnected()
    }}>
      <div className="space-y-4 pb-2">
        <label className="block">
          <span className="section-label mb-1.5 block">接口地址</span>
          <input
            type="url"
            value={base}
            onChange={event => setBase(event.target.value)}
            placeholder="OpenCode Go 留空"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="h-11 w-full rounded-[11px] bg-field px-3 text-[16px] outline-none placeholder:text-quiet"
          />
        </label>
        <label className="block">
          <span className="section-label mb-1.5 block">API Key</span>
          <input
            type="password"
            value={key}
            onChange={event => setKey(event.target.value)}
            autoComplete="off"
            className="h-11 w-full rounded-[11px] bg-field px-3 text-[16px] outline-none"
          />
        </label>
        <p className="text-[13px] leading-relaxed text-quiet">
          OpenCode Go 的接口地址留空即可。Key 从订阅所在工作区的个人 API Keys 中复制。
        </p>
        <button
          type="button"
          onClick={() => void save()}
          disabled={connecting}
          className="h-11 w-full rounded-[12px] bg-brand text-[16px] font-medium text-brand-contrast active:opacity-80"
        >
          {connecting ? '正在获取模型…' : '连接并选择模型'}
        </button>
        {message ? <p role="alert" className="text-center text-[13px] text-quiet">{message}</p> : null}
      </div>
    </Sheet>
  )
}

function formatTokens(value: number): string {
  if (!value) return '—'
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 1000) return `${(value / 1000).toFixed(1)}K`
  return String(value)
}
