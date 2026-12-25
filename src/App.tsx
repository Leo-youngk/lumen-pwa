import { Activity, Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { ChatScreen } from '@/screens/ChatScreen'
import { SignInScreen } from '@/screens/SignInScreen'
import { Sheet } from '@/components/Sheet'
import { ContextSheet } from '@/components/ContextSheet'
import { SideDrawer } from '@/components/SideDrawer'
import { List, Row } from '@/components/List'
import { Icon } from '@/components/Icon'
import { importEpub, prepareEpubImporter } from '@/lib/epub'
import { isPinned, newId, putBook, saveConversations, sortConversations, type BookRecord, type Conversation } from '@/lib/store'
import { useLumen } from '@/state/LumenContext'
import { useTheme, useViewport } from '@/lib/viewport'
import { useServiceWorker } from '@/lib/useServiceWorker'
import { UpdateBanner } from '@/components/UpdateBanner'
import { cn } from '@/lib/cn'
import type { MemorySeed } from '@/components/MemorySettings'
import { clearChatDraft } from '@/hooks/useChatDraft'

/** Secondary screens stay out of the shell bundle: none of them is on the first paint. */
const MemoryEditor = lazy(() => import('@/components/MemorySettings').then(m => ({ default:m.MemoryEditor })))
const HistoryScreen = lazy(() => import('@/screens/HistoryScreen').then(m => ({ default: m.HistoryScreen })))
const SettingsScreen = lazy(() => import('@/screens/SettingsScreen').then(m => ({ default: m.SettingsScreen })))
const UsageScreen = lazy(() => import('@/screens/UsageScreen').then(m => ({ default: m.UsageScreen })))
const BranchMap = lazy(() => import('@/screens/BranchMap').then(m => ({ default: m.BranchMap })))
const ModelSheet = lazy(() => import('@/screens/ModelSheet').then(m => ({ default: m.ModelSheet })))
const ScopeSheet = lazy(() => import('@/screens/ModelSheet').then(m => ({ default: m.ScopeSheet })))

/** Count direct branches of a conversation before it is deleted. */
function branchDependents(conversations: Conversation[], id: string): number {
  return conversations.filter(item => item.branchOrigin?.conversationId === id).length
}

type Route = 'home' | 'chat' | 'history' | 'settings' | 'usage'

export function App() {
  const {
    status, retrySession, settings, active, activeId, streaming, openConversation, startConversation,
    updateConversation, togglePin, clearAll, deleteConversation, conversations,
    storageError,
  } = useLumen()
  const [route, setRoute] = useState<Route>('home')
  const settingsReturn = useRef<Route>('home')
  const [homeKey, setHomeKey] = useState(0)
  const navigationRevision = useRef(0)
  const [memorySeed,setMemorySeed] = useState<MemorySeed|null>(null)
  const [drawer, setDrawer] = useState(false)
  const [models, setModels] = useState(false)
  const [scope, setScope] = useState(false)
  const [options, setOptions] = useState(false)
  const [branches, setBranches] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<{ id: string; title: string; dependents: number } | null>(null)
  const [jumpTarget, setJumpTarget] = useState<{ conversationId: string; messageId: string; request: number } | null>(null)
  const [importStatus, setImportStatus] = useState('')
  const uploading = Boolean(importStatus)
  const uploadInFlight = useRef(false)
  const [uploadError, setUploadError] = useState('')

  useViewport()
  useTheme(settings.theme)
  const busy = status === 'checking' || streaming || uploading
  const appUpdate = useServiceWorker(busy, () => saveConversations(conversations))
  useEffect(() => {
    if (status === 'authenticated') prepareEpubImporter()
  }, [status])

  const navigate = useCallback((next: Route) => {
    if ((next === 'settings' || next === 'usage') && route !== 'settings' && route !== 'usage') {
      settingsReturn.current = route
    }
    navigationRevision.current += 1
    setDrawer(false)
    setOptions(false)
    if (next === 'home') openConversation(null)
    setRoute(next)
  }, [openConversation, route])

  const newConversation = useCallback(() => {
    clearChatDraft('home')
    setHomeKey(key => key + 1)
    navigate('home')
  }, [navigate])

  const openChat = useCallback((id: string, messageId?: string | null) => {
    openConversation(id)
    // A search hit opens the conversation scrolled to the real message.
    setJumpTarget(messageId ? { conversationId: id, messageId, request: navigationRevision.current + 1 } : null)
    navigate('chat')
  }, [navigate, openConversation])

  const upload = useCallback(async (file: File, targetId: string | null) => {
    if (uploadInFlight.current || streaming) return
    const revision = navigationRevision.current
    uploadInFlight.current = true
    setImportStatus('正在本机导入 EPUB…')
    setUploadError('')
    try {
      const result = await importEpub(file, (done, total) => setImportStatus('正在提取正文 ' + done + '/' + total + '…'))
      const book: BookRecord = {
        id: newId(),
        title: result.title || file.name.replace(/\.epub$/i, ''),
        author: result.author,
        chapterCount: result.chapters.length,
        charCount: result.charCount,
        unreadable: result.unreadable,
        missingSections: result.missingSections,
        focusChapter: null,
      }
      setImportStatus('正在保存书籍…')
      try {
        await putBook(book, result.chapters)
      } catch {
        throw new Error('书籍已解析，但本机存储不可用或空间不足，未能保存。请释放存储空间后重试。')
      }
      if (targetId) {
        updateConversation(targetId, { book })
      } else {
        const stillOnHome = revision === navigationRevision.current
        startConversation({ title: book.title, book }, stillOnHome)
        if (stillOnHome) navigate('chat')
      }
    } catch (failure) {
      setUploadError(failure instanceof Error ? failure.message : '未能导入 EPUB，请重新选择文件。')
    } finally {
      uploadInFlight.current = false
      setImportStatus('')
    }
  }, [navigate, startConversation, streaming, updateConversation])

  if (status === 'checking') {
    return (
      <div className="app-frame grid place-items-center">
        <div role="status" className="flex items-center gap-2 text-[14px] text-quiet">
          <span className="size-3.5 animate-spin rounded-full border-2 border-(--separator-strong) border-t-brand" />
          正在确认会话
        </div>
      </div>
    )
  }

  if (status === 'unavailable') {
    return (
      <div className="app-frame grid place-items-center px-6 text-center">
        <UpdateBanner
          available={appUpdate.available}
          dismissed={appUpdate.dismissed}
          busy={busy}
          updating={appUpdate.updating}
          notice={appUpdate.notice}
          onUpdate={() => void appUpdate.applyUpdate()}
          onDismiss={appUpdate.dismissUpdate}
          className="top-4"
        />
        <div>
          <h1 className="text-[20px] font-semibold">暂时无法连接 Lumen</h1>
          <p className="mt-2 text-[15px] text-secondary">请检查网络连接，或稍后重试。</p>
          <button
            type="button"
            onClick={retrySession}
            className="mt-5 min-h-11 rounded-full bg-brand px-5 text-[15px] text-brand-contrast active:opacity-80"
          >
            重新连接
          </button>
        </div>
      </div>
    )
  }

  if (status === 'unauthenticated') {
    return (
      <div className="app-frame">
        <UpdateBanner
          available={appUpdate.available}
          dismissed={appUpdate.dismissed}
          busy={busy}
          updating={appUpdate.updating}
          notice={appUpdate.notice}
          onUpdate={() => void appUpdate.applyUpdate()}
          onDismiss={appUpdate.dismissUpdate}
          className="top-4"
        />
        <div className="app-panel">
          <SignInScreen />
        </div>
      </div>
    )
  }

  return (
    <div className="app-frame">
      <div className="app-panel flex">
        <Sidebar route={route} hasUpdate={appUpdate.available} onNavigate={navigate} onOpen={openChat} onNew={newConversation} />

        <main className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden">
          <UpdateBanner
            available={appUpdate.available}
            dismissed={appUpdate.dismissed}
            busy={busy}
            updating={appUpdate.updating}
            notice={appUpdate.notice}
            onUpdate={() => void appUpdate.applyUpdate()}
            onDismiss={appUpdate.dismissUpdate}
            className="top-14"
          />
          <Activity mode={route === 'home' || route === 'chat' ? 'visible' : 'hidden'}>
            <ChatScreen
              key={homeKey}
              onOpenDrawer={() => setDrawer(true)}
              onOpenOptions={() => setOptions(true)}
              onOpenModels={() => setModels(true)}
              onOpenScope={() => setScope(true)}
              onNew={newConversation}
              onUpload={file => void upload(file, activeId)}
              importStatus={importStatus}
              onSent={() => navigate('chat')}
              jumpRequest={jumpTarget?.request ?? 0}
              jumpMessageId={jumpTarget?.conversationId === activeId ? jumpTarget.messageId : null}
            />
          </Activity>

          {route === 'history' ? (
            <Suspense fallback={<ScreenFallback label="正在打开对话列表" />}>
              <HistoryScreen
                onBack={() => navigate('home')}
                onNew={newConversation}
                onOpen={openChat}
                onJump={(id, messageId) => openChat(id, messageId)}
              />
            </Suspense>
          ) : null}

          {route === 'settings' ? (
            <Suspense fallback={<ScreenFallback label="正在打开设置" />}>
              <SettingsScreen
                onBack={() => navigate(settingsReturn.current)}
                onOpenModels={() => setModels(true)}
                onOpenUsage={() => navigate('usage')}
                appUpdate={appUpdate}
                updateBusy={busy}
              />
            </Suspense>
          ) : null}

          {route === 'usage' ? (
            <Suspense fallback={<ScreenFallback label="正在打开用量" />}>
              <UsageScreen onBack={() => navigate(settingsReturn.current)} />
            </Suspense>
          ) : null}
        </main>
      </div>

      <Suspense fallback={null}>
        <ModelSheet open={models} onClose={() => setModels(false)} />
        <ScopeSheet open={scope} onClose={() => setScope(false)} />
      </Suspense>
      {memorySeed && <Suspense fallback={null}><MemoryEditor open seed={memorySeed} onClose={()=>setMemorySeed(null)} /></Suspense>}
      <ContextSheet open={contextOpen} onClose={() => setContextOpen(false)} />
      <BranchMap open={branches} onClose={() => setBranches(false)} focusId={activeId ?? null} />
      <Sheet open={Boolean(pendingDelete)} title="删除对话" onClose={() => setPendingDelete(null)}>
        <div className="space-y-3 pb-2">
          <p className="text-[15px] leading-relaxed">删除「{pendingDelete?.title}」？</p>
          {pendingDelete?.dependents ? (
            <p className="rounded-[12px] bg-field p-3 text-[13px] leading-relaxed text-secondary">
              这个对话有 {pendingDelete.dependents} 个分支。分支是独立的，删除父对话不会删除它们，但它们会从分支图里失去原来的分叉点。
            </p>
          ) : (
            <p className="text-[13px] leading-relaxed text-quiet">删除后无法恢复。</p>
          )}
          <button
            type="button"
            onClick={() => {
              if (!pendingDelete) return
              deleteConversation(pendingDelete.id)
              if (pendingDelete.id === activeId) navigate('home')
              setPendingDelete(null)
            }}
            className="w-full rounded-[14px] bg-danger py-3.5 text-center text-[17px] text-white active:opacity-60"
          >
            删除
          </button>
        </div>
      </Sheet>

      {/* Remove navigation overlays before the Settings page paints. */}
      {route !== 'settings' ? <SideDrawer
        open={drawer}
        onClose={() => setDrawer(false)}
        conversations={conversations}
        activeId={activeId}
        onOpen={openChat}
        onNew={newConversation}
        onSearch={() => navigate('history')}
        onSettings={() => navigate('settings')}
        onDelete={id => {
          const target = conversations.find(item => item.id === id)
          if (!target) return
          setPendingDelete({
            id,
            title: target.title,
            dependents: branchDependents(conversations, id),
          })
        }}
      /> : null}

      {route !== 'settings' ? <Sheet open={options} title="对话选项" onClose={() => setOptions(false)}>
        <div className="-mx-4">
          <List>
            <Row
              icon="plus"
              label="新对话"
              onClick={() => {
                newConversation()
                setOptions(false)
              }}
            />
            {active ? (
              <Row
                icon="pin"
                label={isPinned(active) ? '取消置顶' : '置顶对话'}
                onClick={() => {
                  togglePin(active.id)
                  setOptions(false)
                }}
              />
            ) : null}
            {activeId ? (
              <Row
                icon="chat"
                label="对话分支"
                onClick={() => {
                  setBranches(true)
                  setOptions(false)
                }}
              />
            ) : null}
            {active?.messages.some(m=>m.role==='user') ? (
              <Row
                icon="idea"
                label="留下学习线索"
                onClick={() => {
                  const m = active.messages.filter(item=>item.role==='user').at(-1)
                  if (!m) return
                  setOptions(false)
                  setMemorySeed({ text:m.content, source:{ conversationId:active.id, messageId:m.id, at:m.createdAt } })
                }}
              />
            ) : null}
            {active ? (
              <Row
                icon="usage"
                label="上下文管理"
                onClick={() => {
                  setContextOpen(true)
                  setOptions(false)
                }}
              />
            ) : null}
            <Row
              icon="settings"
              label="设置"
              onClick={() => {
                navigate('settings')
                setOptions(false)
              }}
            />
          </List>
          {activeId ? (
            <button
              type="button"
              onClick={() => {
                const target = conversations.find(item => item.id === activeId)
                if (target) {
                  setPendingDelete({
                    id: activeId,
                    title: target.title,
                    dependents: branchDependents(conversations, activeId),
                  })
                }
                setOptions(false)
              }}
              className="mx-4 mb-2 w-[calc(100%-2rem)] rounded-[14px] bg-surface py-3.5 text-center text-[17px] text-danger active:opacity-60"
            >
              删除当前对话
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => {
              clearAll()
              navigate('home')
              setOptions(false)
            }}
            className="mx-4 w-[calc(100%-2rem)] py-2 text-center text-[13px] text-quiet active:opacity-50"
          >
            清空全部对话
          </button>
        </div>
      </Sheet> : null}

      {uploadError || storageError ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-24 z-40 flex justify-center px-4">
          <p
            role="alert"
            className="pointer-events-auto max-w-[420px] rounded-[12px] bg-accent-orange px-3.5 py-2.5 text-[13.5px] leading-snug text-accent-orange-ink shadow-lg"
            onClick={() => setUploadError('')}
          >
            {uploadError || storageError}
          </p>
        </div>
      ) : null}
    </div>
  )
}

function ScreenFallback({ label }: { label: string }) {
  return (
    <div role="status" className="grid h-full place-items-center text-[14px] text-quiet">
      {label}…
    </div>
  )
}

/**
 * Desktop sidebar. On a phone it is hidden entirely: iOS has no persistent
 * side rail in a single-column app, and the nav bar's history button covers
 * the same job.
 */
function Sidebar({
  route,
  hasUpdate,
  onNavigate,
  onOpen,
  onNew,
}: {
  route: Route
  hasUpdate?: boolean
  onNavigate: (route: Route) => void
  onOpen: (id: string) => void
  onNew: () => void
}) {
  const { conversations, activeId } = useLumen()

  return (
    <aside
      aria-label="对话导航"
      className="hidden w-[268px] shrink-0 flex-col border-r border-(--separator) bg-sidebar lg:flex"
    >
      <div className="flex items-center gap-2 px-4 pt-3.5 pb-3">
        <span className="grid size-7 place-items-center rounded-[8px] bg-ink text-[13px] font-bold text-brand-contrast">L</span>
        <span className="text-[15px] font-semibold tracking-tight">Lumen</span>
      </div>

      <div className="px-3">
        <button
          type="button"
          onClick={onNew}
          className="flex h-9 w-full items-center justify-center gap-1.5 rounded-[9px] bg-surface text-[14px] font-medium hairline-t hairline-b active:opacity-70"
        >
          <span className="text-[17px] leading-none">+</span> 新对话
        </button>
      </div>

      <nav className="scroll-pane mt-4 min-h-0 flex-1 px-2">
        {conversations.length ? (
          <>
            <p className="section-label mb-1.5 px-2 text-[11px]">对话</p>
            {sortConversations(conversations).slice(0, 20).map(conversation => (
              <button
                key={conversation.id}
                type="button"
                aria-current={conversation.id === activeId ? 'page' : undefined}
                onClick={() => onOpen(conversation.id)}
                className={cn(
                  'flex h-8 w-full items-center gap-2 rounded-[7px] px-2 text-left text-[13.5px]',
                  conversation.id === activeId
                    ? 'bg-(--glass-chrome) text-ink'
                    : 'text-secondary hover:bg-(--separator)',
                )}
              >
                {isPinned(conversation) ? <Icon name="pin" size={13} className="shrink-0 text-brand-ink" /> : null}
                <span className="truncate">{conversation.title}</span>
              </button>
            ))}
          </>
        ) : (
          <p className="px-2 text-[13px] text-quiet">还没有对话</p>
        )}
      </nav>

      <div className="border-t border-(--separator) p-2">
        <SidebarLink active={route === 'history'} onClick={() => onNavigate('history')}>
          全部对话
        </SidebarLink>
        <SidebarLink active={route === 'usage'} onClick={() => onNavigate('usage')}>
          用量与性能
        </SidebarLink>
        <SidebarLink active={route === 'settings'} onClick={() => onNavigate('settings')}>
          <span>设置</span>
          {hasUpdate ? <span aria-label="有新版本" className="ml-auto size-2 rounded-full bg-(--color-action)" /> : null}
        </SidebarLink>
      </div>
    </aside>
  )
}

function SidebarLink({
  children,
  active,
  onClick,
}: {
  children: React.ReactNode
  active?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex h-8 w-full items-center rounded-[7px] px-2 text-left text-[13.5px]',
        active ? 'bg-(--glass-chrome) text-ink' : 'text-secondary hover:bg-(--separator)',
      )}
    >
      {children}
    </button>
  )
}
