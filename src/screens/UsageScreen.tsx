import { useMemo, useState } from 'react'
import { NavigationBar, BarButton } from '@/components/NavigationBar'
import { List, Row } from '@/components/List'
import { useLumen } from '@/state/LumenContext'
import {
  aggregate,
  byModel,
  filterByRange,
  formatMs,
  formatPercent,
  formatRate,
  type RequestMetrics,
} from '@/lib/metrics'
import { cn } from '@/lib/cn'

type Range = '7d' | '30d' | 'all'

const RANGES: { value: Range; label: string }[] = [
  { value: '7d', label: '7 天' },
  { value: '30d', label: '30 天' },
  { value: 'all', label: '全部' },
]

function tokens(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '未知'
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return String(value)
}

/**
 * Usage centre.
 *
 * Two sources are deliberately kept apart: per-request records written since
 * this build, and the legacy device-wide total from earlier sessions. The old
 * counter cannot be split by model or time, so it is only shown when no
 * per-request detail exists, and never added to the new totals.
 */
export function UsageScreen({ onBack }: { onBack: () => void }) {
  const { metrics, usage, clearRequestMetrics, modelLabel } = useLumen()
  const [range, setRange] = useState<Range>('7d')
  const [openRequest, setOpenRequest] = useState<string | null>(null)

  const records = useMemo(() => filterByRange(metrics, range), [metrics, range])
  const totals = useMemo(() => aggregate(records), [records])
  const series = useMemo(() => byModel(records), [records])
  const hasDetail = records.length > 0

  return (
    <div className="flex h-full min-h-0 flex-col">
      <NavigationBar
        title="用量与性能"
        onBack={onBack}
        trailing={<BarButton bold onClick={onBack}>完成</BarButton>}
      />

      <div className="scroll-pane min-h-0 flex-1 overscroll-contain">
        <div className="mx-auto w-full max-w-[720px] px-1 pt-2 pb-10">
          <div className="mb-4 flex gap-1 px-4">
            {RANGES.map(item => (
              <button
                key={item.value}
                type="button"
                aria-pressed={range === item.value}
                onClick={() => setRange(item.value)}
                className={cn(
                  'min-h-9 rounded-full px-3.5 text-[14px] transition-colors duration-100',
                  range === item.value ? 'bg-ink text-brand-contrast' : 'bg-field text-secondary',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>

          {hasDetail ? (
            <>
              <List header="累计 Token" footer="按请求归集；供应商未上报的请求不计入合计。">
                <Row label="合计" value={tokens(totals.total)} />
                <Row label="输入 / 输出" value={`${tokens(totals.input)} / ${tokens(totals.output)}`} />
                {typeof totals.reasoningOutput === 'number' ? (
                  <Row label="思考 Token" value={tokens(totals.reasoningOutput)} />
                ) : null}
                <Row
                  label="请求成功率"
                  value={totals.successRate === undefined ? '未知' : formatPercent(totals.successRate)}
                  detail={`${totals.completed} 完成 · ${totals.failed} 失败 · ${totals.canceled} 取消 · ${totals.incomplete} 未完成`}
                />
              </List>

              <List
                header="性能"
                footer="首字延迟是本机实测；生成速度只统计有完整输出量与正文时段的请求。"
              >
                <Row label="首字延迟" value={formatMs(totals.firstTextMs)} />
                <Row label="平均生成速度" value={formatRate(totals.tokensPerSecond)} />
              </List>

              <List
                header="缓存"
                footer={`Prompt 缓存只统计同时上报缓存读取量与输入总量的请求，覆盖 ${formatPercent(totals.cacheCoverage)}。本地阅读笔记命中与供应商缓存分开计算。`}
              >
                <Row
                  label="Prompt 缓存读取命中"
                  value={totals.cacheHitRate === undefined ? '供应商未提供' : formatPercent(totals.cacheHitRate)}
                />
                <Row label="缓存读取 Token" value={tokens(totals.cacheReadInput)} />
                <Row label="缓存写入 Token" value={tokens(totals.cacheWriteInput)} />
                <Row
                  label="阅读笔记复用"
                  value={totals.noteCacheEligible
                    ? `${totals.noteCacheHits}/${totals.noteCacheEligible} 批`
                    : '本次范围内无书籍批次'}
                />
              </List>

              {series.length ? (
                <section className="mb-6">
                  <h2 className="section-label mb-2 px-4">按模型</h2>
                  <div className="rounded-[15px] bg-surface p-4 hairline-t hairline-b">
                    <StackedBars buckets={series} />
                  </div>
                </section>
              ) : null}

              <section className="mb-6">
                <h2 className="section-label mb-2 px-4">请求明细</h2>
                <div className="overflow-hidden rounded-[15px] bg-surface hairline-t hairline-b">
                  {records.slice().reverse().slice(0, 60).map(record => (
                    <RequestRow
                      key={record.id}
                      record={record}
                      label={modelLabel(record.modelId)}
                      open={openRequest === record.id}
                      onToggle={() => setOpenRequest(current => (current === record.id ? null : record.id))}
                    />
                  ))}
                </div>
              </section>

              <button
                type="button"
                onClick={clearRequestMetrics}
                className="mx-4 mb-6 w-[calc(100%-2rem)] py-2 text-center text-[13px] text-quiet active:opacity-50"
              >
                清空请求明细（不影响对话与书籍）
              </button>
            </>
          ) : (
            <List
              header="本设备累计"
              footer="旧版本只记录了设备总量，没有按请求或模型拆分，无法补出历史走势。此后产生的请求会显示明细。"
            >
              <Row label="累计 Token" value={tokens(usage.total)} />
              <Row label="输入" value={tokens(usage.input)} />
              <Row label="输出" value={tokens(usage.output)} />
              {usage.unreported ? <Row label="未返回用量的请求" value={String(usage.unreported)} /> : null}
            </List>
          )}
        </div>
      </div>
    </div>
  )
}

function StackedBars({ buckets }: { buckets: { key: string; label: string; input: number; output: number }[] }) {
  const max = Math.max(1, ...buckets.map(bucket => bucket.input + bucket.output))
  return (
    <ul className="space-y-3">
      {buckets.map(bucket => {
        const total = bucket.input + bucket.output
        const width = (total / max) * 100
        return (
          <li key={bucket.key}>
            <div className="mb-1 flex items-baseline justify-between text-[12.5px]">
              <span className="truncate pr-2">{bucket.label}</span>
              <span className="shrink-0 tabular-nums text-quiet">{tokens(total)}</span>
            </div>
            <div className="h-2.5 overflow-hidden rounded-full bg-(--separator)">
              <div className="flex h-full" style={{ width: `${Math.max(2, width)}%` }}>
                <div className="h-full bg-ink" style={{ flex: bucket.output }} />
                <div className="h-full bg-(--separator-strong)" style={{ flex: bucket.input }} />
              </div>
            </div>
          </li>
        )
      })}
      <li className="flex items-center gap-3 pt-1 text-[11.5px] text-quiet">
        <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-ink" />输出</span>
        <span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-(--separator-strong)" />输入</span>
      </li>
    </ul>
  )
}

function RequestRow({
  record,
  label,
  open,
  onToggle,
}: {
  record: RequestMetrics
  label: string
  open: boolean
  onToggle: () => void
}) {
  const at = new Date(record.startedAt)
  const statusText = { completed: '完成', failed: '失败', canceled: '取消', incomplete: '未完成' }[record.status]
  return (
    <div className="border-b border-(--separator) last:border-b-0">
      <button type="button" onClick={onToggle} className="flex w-full items-center gap-3 px-4 py-2.5 text-left">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] leading-tight">{label}</span>
          <span className="mt-0.5 block truncate text-[12.5px] text-quiet">
            {at.toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
            {' · '}{statusText}{record.usage.providerReported ? '' : ' · 未上报用量'}
          </span>
        </span>
        <span className="shrink-0 text-[13px] tabular-nums text-quiet">{tokens(record.usage.total)}</span>
      </button>
      {open ? (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 px-4 pb-3 text-[12.5px]">
          <Detail label="输入" value={tokens(record.usage.inputTotal)} />
          <Detail label="输出" value={tokens(record.usage.outputTotal)} />
          <Detail label="首字延迟" value={formatMs(record.firstTextMs)} />
          <Detail label="总耗时" value={formatMs(record.totalMs)} />
          <Detail label="子请求" value={String(record.subrequests)} />
          <Detail label="未上报子请求" value={String(record.unreportedSubrequests)} />
          <Detail label="重试" value={String(record.retryCount)} />
          <Detail label="用量来源" value={record.usage.source} />
          {record.failureCode ? <Detail label="错误代码" value={record.failureCode} /> : null}
          {record.requestId ? <div className="col-span-2"><Detail label="请求编号" value={record.requestId} /></div> : null}
        </dl>
      ) : null}
    </div>
  )
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-2">
      <dt className="text-quiet">{label}</dt>
      <dd className="min-w-0 break-all text-right tabular-nums">{value}</dd>
    </div>
  )
}
