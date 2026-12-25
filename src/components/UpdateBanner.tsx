import { useEffect, useRef, useState } from 'react'
import { Icon } from '@/components/Icon'
import { cn } from '@/lib/cn'

type AriaNotifyDocument = Document & {
  ariaNotify?: (message: string) => void
}

export interface UpdateBannerProps {
  available: boolean
  dismissed: boolean
  busy: boolean
  updating: boolean
  notice: string
  onUpdate: () => void
  onDismiss: () => void
  className?: string
}

/**
 * Non-intrusive update notification region. The container stays mounted so
 * assistive technologies can consistently discover update availability and
 * announcements never steal keyboard focus.
 */
export function UpdateBanner({
  available,
  dismissed,
  busy,
  updating,
  notice,
  onUpdate,
  onDismiss,
  className,
}: UpdateBannerProps) {
  const prevAvailable = useRef(false)
  const [liveAnnouncement, setLiveAnnouncement] = useState('')

  useEffect(() => {
    if (available && !prevAvailable.current) {
      const message = '发现新版本，可执行更新操作'
      const notify = (document as AriaNotifyDocument).ariaNotify
      if (typeof notify === 'function') {
        notify.call(document, message)
      } else {
        setLiveAnnouncement(message)
      }
    } else if (!available) {
      setLiveAnnouncement('')
    }
    prevAvailable.current = available
  }, [available])

  return (
    <div role="region" aria-label="应用更新通知">
      <span className="sr-only" role="status" aria-live="polite">
        {liveAnnouncement}
      </span>

      {available && !dismissed ? (
        <div className={cn('pointer-events-none absolute inset-x-0 z-30 flex justify-center px-3', className)}>
          <div className="pointer-events-auto flex max-w-[min(420px,calc(100%-0.5rem))] flex-wrap items-center justify-center gap-2 rounded-[22px] px-3 py-1.5 text-[13.5px] leading-snug text-ink glass-chrome">
            <Icon
              name="refresh"
              size={15}
              className={cn('shrink-0 text-(--color-action)', updating && 'animate-spin')}
            />
            {notice ? (
              <span className="text-danger">{notice}</span>
            ) : updating ? (
              <span>正在保存并更新…</span>
            ) : busy ? (
              <span>发现新版本 · 完成后可更新</span>
            ) : (
              <span>发现新版本</span>
            )}
            <button
              type="button"
              onClick={onUpdate}
              disabled={busy || updating}
              title={busy ? '请等待当前回复或导入完成后更新' : '立即切换到最新版本'}
              className="min-h-8 shrink-0 rounded-full bg-brand px-3 text-[13px] font-medium text-brand-contrast transition-opacity active:opacity-80 disabled:opacity-45"
            >
              {updating ? '更新中…' : '立即更新'}
            </button>
            <button
              type="button"
              onClick={onDismiss}
              disabled={updating}
              aria-label="暂不更新"
              title="稍后可在设置中更新"
              className="grid size-8 shrink-0 place-items-center rounded-full text-quiet transition-colors hover:bg-(--separator) active:opacity-60 disabled:opacity-35"
            >
              <Icon name="close" size={14} strokeWidth={2} />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
