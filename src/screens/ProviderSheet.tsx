import { useState } from 'react'
import { Sheet } from '@/components/Sheet'
import { List, Row } from '@/components/List'
import { Icon, IconButton } from '@/components/Icon'
import { useLumen } from '@/state/LumenContext'
import {
  describeBaseUrl,
  maskKey,
  newProviderId,
  validateBaseUrl,
  type ProviderProfile,
} from '@/lib/providers'
import { cn } from '@/lib/cn'

/**
 * Provider management.
 *
 * A failed probe never overwrites a working configuration: the profile keeps
 * its previous values and only the probe result is recorded.
 */
export function ProviderSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { providers, activeProvider, selectProvider, saveProvider, removeProvider, testProvider } = useLumen()
  const [editing, setEditing] = useState<ProviderProfile | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<ProviderProfile | null>(null)

  function startNew() {
    setEditing({
      id: newProviderId(),
      name: '',
      baseUrl: '',
      apiKey: '',
      kind: 'custom',
      updatedAt: Date.now(),
      enabled: true,
    })
  }

  return (
    <>
      <Sheet open={open} title="模型服务" onClose={onClose} size="tall">
        <div className="-mx-4">
          <div className="mb-3 flex items-center justify-between px-4">
            <p className="text-[13px] text-quiet">选择当前使用的服务；每个服务单独保存地址与 Key。</p>
            <IconButton icon="plus" label="添加服务" variant="quiet" onClick={startNew} />
          </div>

          {providers.length ? (
            <List>
              {providers.map(profile => {
                const active = profile.id === activeProvider?.id
                return (
                  <div key={profile.id}>
                    <Row
                      icon="provider"
                      label={profile.name || describeBaseUrl(profile.baseUrl)}
                      detail={[
                        describeBaseUrl(profile.baseUrl),
                        profile.probe ? (profile.probe.ok ? `${profile.probe.modelCount} 个模型` : '上次测试失败') : '尚未测试',
                      ].join(' · ')}
                      value={active ? '使用中' : undefined}
                      selected={active}
                      onClick={() => {
                        selectProvider(profile.id)
                        onClose()
                      }}
                    />
                    <div className="flex items-center gap-2 px-4 pb-2.5 text-[13px]">
                      <span className="text-quiet">{maskKey(profile.apiKey) || '使用服务端密钥'}</span>
                      <span className="flex-1" />
                      <button
                        type="button"
                        onClick={() => setEditing(profile)}
                        className="rounded-md px-2 py-1 text-brand active:opacity-60"
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(profile)}
                        className="rounded-md px-2 py-1 text-danger active:opacity-60"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                )
              })}
            </List>
          ) : (
            <p className="px-4 py-6 text-center text-[14px] text-quiet">还没有配置模型服务</p>
          )}

          <p className="px-4 text-[12.5px] leading-relaxed text-quiet">
            Lumen 的 Worker 只接受 https:// 公网地址，无法访问本机或内网服务。删除服务不会删除已有对话。
          </p>
        </div>
      </Sheet>

      <ProviderEditor
        profile={editing}
        onClose={() => setEditing(null)}
        onSave={profile => {
          saveProvider(profile)
          setEditing(null)
        }}
        onTest={testProvider}
      />

      <Sheet open={Boolean(confirmDelete)} title="删除服务" onClose={() => setConfirmDelete(null)}>
        <div className="space-y-3 pb-2">
          <p className="text-[15px] leading-relaxed">
            删除「{confirmDelete?.name || describeBaseUrl(confirmDelete?.baseUrl ?? '')}」？
          </p>
          <p className="text-[13px] leading-relaxed text-quiet">
            已有对话、书籍与历史都会保留。如果这是唯一的服务，需要重新添加后才能继续对话。
          </p>
          <button
            type="button"
            onClick={() => {
              if (confirmDelete) removeProvider(confirmDelete.id)
              setConfirmDelete(null)
            }}
            className="w-full rounded-[14px] bg-danger py-3.5 text-center text-[17px] text-white active:opacity-60"
          >
            删除
          </button>
        </div>
      </Sheet>
    </>
  )
}

function ProviderEditor({
  profile,
  onClose,
  onSave,
  onTest,
}: {
  profile: ProviderProfile | null
  onClose: () => void
  onSave: (profile: ProviderProfile) => void
  onTest: (profile: ProviderProfile) => Promise<{ ok: boolean; message: string; count: number }>
}) {
  const [name, setName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [message, setMessage] = useState('')
  const [testing, setTesting] = useState(false)
  const [seed, setSeed] = useState<string | null>(null)

  // Reset the fields when a different profile is opened.
  if (profile && seed !== profile.id) {
    setSeed(profile.id)
    setName(profile.name)
    setBaseUrl(profile.baseUrl)
    setApiKey(profile.apiKey)
    setMessage('')
  }

  if (!profile) return null

  // A local binding keeps the narrowing inside the handlers below.
  const current: ProviderProfile = profile
  const invalid = validateBaseUrl(baseUrl)

  async function runTest() {
    if (testing || invalid) return
    setTesting(true)
    setMessage('正在连接…')
    const result = await onTest({ ...current, baseUrl, apiKey })
    setTesting(false)
    setMessage(result.message)
  }

  function save() {
    if (invalid) {
      setMessage(invalid)
      return
    }
    // An empty key is allowed only for the server-side endpoint, where the
    // Worker holds its own secret.
    if (baseUrl.trim() && !apiKey.trim()) {
      setMessage('自定义接口需要填写 API Key。')
      return
    }
    onSave({
      ...current,
      name: name.trim() || (baseUrl.trim() ? '自定义接口' : 'OpenCode Go'),
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim().replace(/^Bearer\s+/i, ''),
      kind: baseUrl.trim() ? 'custom' : 'opencode-go',
      updatedAt: Date.now(),
    })
  }

  return (
    <Sheet open title={profile.name ? '编辑服务' : '添加服务'} onClose={onClose}>
      <div className="space-y-4 pb-2">
        <label className="block">
          <span className="section-label mb-1.5 block">名称</span>
          <input
            type="text"
            value={name}
            onChange={event => setName(event.target.value)}
            placeholder="留空自动命名"
            className="h-11 w-full rounded-[11px] bg-field px-3 text-[16px] outline-none placeholder:text-quiet"
          />
        </label>
        <label className="block">
          <span className="section-label mb-1.5 block">接口地址</span>
          <input
            type="url"
            value={baseUrl}
            onChange={event => setBaseUrl(event.target.value)}
            placeholder="留空使用 OpenCode Go 默认端点"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className={cn(
              'h-11 w-full rounded-[11px] bg-field px-3 text-[16px] outline-none placeholder:text-quiet',
              invalid && 'ring-1 ring-danger',
            )}
          />
          {invalid ? <span className="mt-1 block text-[12.5px] text-danger">{invalid}</span> : null}
        </label>
        <label className="block">
          <span className="section-label mb-1.5 block">API Key</span>
          <input
            type="password"
            value={apiKey}
            onChange={event => setApiKey(event.target.value)}
            autoComplete="off"
            className="h-11 w-full rounded-[11px] bg-field px-3 text-[16px] outline-none"
          />
        </label>

        <button
          type="button"
          onClick={() => void runTest()}
          disabled={testing || Boolean(invalid)}
          className="flex w-full items-center justify-center gap-2 rounded-[12px] bg-field py-3 text-[15px] font-medium disabled:text-quiet"
        >
          {testing ? <Icon name="refresh" size={16} className="animate-spin" /> : null}
          测试连接并拉取模型
        </button>

        {message ? (
          <p role="status" className="text-[13px] leading-relaxed text-quiet">{message}</p>
        ) : null}

        <button
          type="button"
          onClick={save}
          className="w-full rounded-[14px] bg-brand py-3.5 text-center text-[17px] text-brand-contrast active:opacity-80"
        >
          保存
        </button>
        <p className="text-[12.5px] leading-relaxed text-quiet">
          连接测试只验证模型列表是否可读，不代表生成质量。测试失败不会覆盖已保存的配置。
          地址留空时请求发给 Lumen 的 Worker，由服务端密钥代发。
        </p>
      </div>
    </Sheet>
  )
}
