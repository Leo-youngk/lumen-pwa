/**
 * Context sheet: the breakdown, manual compaction and snapshot history.
 *
 * Loaded on demand — the ring in the composer is the only always-present part,
 * so the sheet's sliders and preview never sit in the shell bundle.
 */
import { useEffect, useMemo, useState } from 'react'
import { Sheet } from '@/components/Sheet'
import { useLumen } from '@/state/LumenContext'
import { listSnapshots, usableSnapshot, planCompaction, type CompactSnapshot } from '@/lib/compact'
import { estimateBreakdown } from '@/lib/contextPlan'
import { useChatDraft } from '@/hooks/useChatDraft'

const PART_LABELS: Record<string, string> = {
  system: '系统与协议',
  history: '历史消息',
  book: '书籍正文',
  quote: '引用',
  compact: '对话摘要',
  draft: '输入草稿',
  'ui-schema': '组件目录',
  other: '其他',
}

export function ContextSheet({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const { active, settings, models, activeProvider, generateCompact, confirmCompact, applyCompact } = useLumen()
  // Read the live draft so the estimate matches what the composer would send.
  const { text: draft, quote } = useChatDraft(active?.id ?? 'home')
  const [busy, setBusy] = useState(false)
  const [keepRecent, setKeepRecent] = useState(6)
  const [preview, setPreview] = useState<{ id: string; summary: string; before: number; after: number } | null>(null)
  const [message, setMessage] = useState('')
  const [snapshots, setSnapshots] = useState<CompactSnapshot[]>([])

  const [applied, setApplied] = useState<CompactSnapshot|null>(null)
  useEffect(() => {
    let current=true
    if(open && active) void usableSnapshot(active.activeCompactId,active.id,active.messages).then(s=>{if(current)setApplied(s)})
    return ()=>{current=false}
  },[open,active])
  const visibleSnapshot = applied?.conversationId===active?.id && applied?.id===active?.activeCompactId ? applied:null
  const model = models.find(item => item.id === active?.model)
  const breakdown = useMemo(
    () => estimateBreakdown({
      messages: (active?.messages ?? []).filter(m=>!visibleSnapshot?.coveredMessageIds.includes(m.id)),
      compactSummary: visibleSnapshot?.summary,
      ui: (settings.generativeUiMode ?? 'auto') !== 'text-only',
      book: active?.book,
      quote,
      draft,
      modelLimit: model?.contextTokens,
      outputReserve: typeof settings.outputTokenLimit === 'number' ? settings.outputTokenLimit : undefined,
    }),
    [active, quote, draft, model, settings.outputTokenLimit, settings.generativeUiMode,visibleSnapshot],
  )
  const plan = useMemo(
    () => (active ? planCompaction(active.messages.map(item => ({
      id: item.id, role: item.role, content: item.content,
    })), keepRecent) : null),
    [active, keepRecent],
  )

  useEffect(() => {
    if (!open || !active) return
    let cancelled = false
    listSnapshots(active.id).then(list => { if (!cancelled) setSnapshots(list) }).catch(() => {})
    return () => { cancelled = true }
  }, [open, active])

  const percent = breakdown.fits === 'unknown'
    ? undefined
    : Math.min(100, Math.round((breakdown.plannedInput / (breakdown.modelLimit ?? 1)) * 100))

  async function runPreview() {
    setBusy(true)
    setMessage('')
    const result = await generateCompact(keepRecent)
    setBusy(false)
    if (!result.ok) {
      setMessage(result.error)
      return
    }
    setPreview(result)
  }

  return (
    <Sheet open={open} title="上下文管理" onClose={onClose} size="tall">
      <div className="-mx-4 space-y-5 pb-2">
        <section className="px-4">
          <h3 className="section-label mb-2">当前会话</h3>
          <p className="text-[15px] tabular-nums">
            {breakdown.fits === 'unknown'
              ? `${breakdown.plannedInput.toLocaleString()} tokens · 模型上限未知`
              : `${breakdown.plannedInput.toLocaleString()} / ${breakdown.modelLimit?.toLocaleString()} tokens（${percent}%）`}
          </p>
          <ul className="mt-2 space-y-1 text-[13px]">
            {breakdown.parts.map(part => (
              <li key={part.kind} className="flex justify-between">
                <span className="text-secondary">{PART_LABELS[part.kind] ?? part.kind}</span>
                <span className="tabular-nums text-quiet">
                  {part.tokens.toLocaleString()}{part.estimated ? '（估算）' : ''}
                </span>
              </li>
            ))}
            {breakdown.reservedOutput ? (
              <li className="flex justify-between">
                <span className="text-secondary">输出预留</span>
                <span className="tabular-nums text-quiet">{breakdown.reservedOutput.toLocaleString()}</span>
              </li>
            ) : null}
          </ul>
          <p className="mt-2 text-[12px] leading-relaxed text-quiet">
            估算方式：{breakdown.estimateMethod}。本页是本地估算，书籍按体量粗估，未计本轮动态选材或记忆；实际输入以服务报告为准。
            {activeProvider ? ` 当前服务：${activeProvider.name}。` : ''}
          </p>
        </section>

        <section className="px-4">
          <h3 className="section-label mb-2">手动 Compact</h3>
          <p className="text-[13px] leading-relaxed text-quiet">
            压缩只改变之后发送的内容，原始历史完整保留，可以随时撤销。生成摘要会发起一次真实模型请求并计费。
          </p>
          <label className="mt-3 block">
            <span className="flex justify-between text-[13px]">
              <span>保留最近轮次</span>
              <span className="tabular-nums text-quiet">{keepRecent}</span>
            </span>
            <input
              type="range"
              min={2}
              max={20}
              step={1}
              value={keepRecent}
              onChange={event => setKeepRecent(Number(event.target.value))}
              className="mt-1 h-1.5 w-full appearance-none rounded-full bg-(--separator-strong) accent-brand"
            />
          </label>
          {plan ? (
            plan.coveredMessageIds.length ? (
              <p className="mt-2 text-[12.5px] text-quiet">
                将压缩 {plan.coveredMessageIds.length} 条消息，估算 {plan.estimatedTokensBefore.toLocaleString()} →{' '}
                {plan.estimatedTokensAfter.toLocaleString()} tokens（摘要约 {plan.estimatedSummaryTokens}）。
              </p>
            ) : (
              <p className="mt-2 text-[12.5px] text-quiet">
                这段对话还太短，没有可压缩的历史。保留轮次调低后才能压缩。
              </p>
            )
          ) : null}
          <button
            type="button"
            disabled={busy || !plan?.coveredMessageIds.length}
            onClick={() => void runPreview()}
            className="mt-3 w-full rounded-[12px] bg-field py-3 text-[15px] font-medium disabled:text-quiet"
          >
            {busy ? '正在生成摘要预览…' : '生成摘要预览'}
          </button>
          {message ? <p role="status" className="mt-2 text-[13px] text-danger">{message}</p> : null}

          {preview ? (
            <div className="mt-3 rounded-[12px] bg-field p-3">
              <p className="mb-1 text-[12.5px] text-quiet">
                预计 {preview.before.toLocaleString()} → {preview.after.toLocaleString()} tokens
              </p>
              <p className="max-h-40 overflow-auto text-[13px] leading-relaxed whitespace-pre-wrap">{preview.summary}</p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void confirmCompact(preview.id).then(ok => {
                      if (!ok) {
                        setMessage('摘要已失效，请重新生成。')
                        return
                      }
                      setPreview(null)
                      setMessage('已应用。之后的请求会使用这个摘要。')
                      if (active) void listSnapshots(active.id).then(setSnapshots)
                    })
                  }}
                  className="flex-1 rounded-[10px] bg-brand py-2.5 text-[14px] text-brand-contrast"
                >
                  应用
                </button>
                <button
                  type="button"
                  onClick={() => setPreview(null)}
                  className="flex-1 rounded-[10px] bg-surface py-2.5 text-[14px]"
                >
                  取消
                </button>
              </div>
            </div>
          ) : null}

          {active?.activeCompactId ? (
            <button
              type="button"
              onClick={() => {
                applyCompact(null)
                setMessage('已撤销压缩，之后的请求会使用完整历史。')
              }}
              className="mt-3 w-full rounded-[12px] bg-surface py-3 text-[15px] text-danger"
            >
              撤销当前压缩
            </button>
          ) : null}
          {snapshots.length ? (
            <p className="mt-2 text-[12px] text-quiet">这个会话已保存 {snapshots.length} 份摘要快照。</p>
          ) : null}
        </section>
      </div>
    </Sheet>
  )
}
