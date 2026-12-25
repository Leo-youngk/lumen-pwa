import { useState } from 'react'
import type { ModelOption } from '@/lib/api'
import { Sheet } from '@/components/Sheet'
import { List, Row } from '@/components/List'
import { Icon, IconButton } from '@/components/Icon'
import { useLumen } from '@/state/LumenContext'
import {
  describeBaseUrl,
  maskKey,
  manualModelOption,
  newProviderId,
  providerChoices,
  providerEndpoint,
  validateBaseUrl,
  type ProviderProfile,
  type ProviderProtocol,
} from '@/lib/providers'
import { cn } from '@/lib/cn'

/**
 * Provider management.
 *
 * A failed probe never overwrites a working configuration: the profile keeps
 * its previous values and only the probe result is recorded.
 */
export function ProviderSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { providers, activeProvider, acpAvailable, selectProvider, saveProvider, removeProvider, listProviderModels, testProvider } = useLumen()
  const [editing, setEditing] = useState<ProviderProfile | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<ProviderProfile | null>(null)
  const hasAcpProfile = providers.some(profile => profile.kind === 'antigravity-acp')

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

  function addAntigravityProfile() {
    const profile: ProviderProfile = {
      id: newProviderId(),
      name: 'Antigravity 官方 ACP',
      baseUrl: '',
      apiKey: '',
      protocol: 'auto',
      kind: 'antigravity-acp',
      updatedAt: Date.now(),
      enabled: true,
    }
    saveProvider(profile)
    selectProvider(profile.id)
    onClose()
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
                      label={profile.name || describeBaseUrl(providerEndpoint(profile.baseUrl, profile.protocol), profile.kind)}
                      detail={[
                        describeBaseUrl(providerEndpoint(profile.baseUrl, profile.protocol), profile.kind),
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
                      <span className="text-quiet">
                        {profile.kind === 'antigravity-acp'
                          ? '服务端官方会话'
                          : maskKey(profile.apiKey) || '使用服务端密钥'}
                      </span>
                      <span className="flex-1" />
                      {profile.kind !== 'antigravity-acp' ? (
                        <button
                          type="button"
                          onClick={() => setEditing(profile)}
                          className="rounded-md px-2 py-1 text-brand active:opacity-60"
                        >
                          编辑
                        </button>
                      ) : null}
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

          {acpAvailable && !hasAcpProfile ? (
            <div className="mx-4 mb-3">
              <button
                type="button"
                onClick={addAntigravityProfile}
                className="w-full rounded-[12px] bg-surface py-3 text-[14px] font-medium text-brand active:opacity-70"
              >
                添加 Antigravity 官方 ACP
              </button>
            </div>
          ) : null}

          <p className="px-4 text-[12.5px] leading-relaxed text-quiet">
            Lumen 的 Worker 只接受 https:// 公网地址，无法访问本机或内网服务。删除服务不会删除已有对话。
          </p>
        </div>
      </Sheet>

      {editing ? <ProviderEditor
        key={editing.id}
        profile={editing}
        onClose={() => setEditing(null)}
        onSave={profile => {
          saveProvider(profile)
          setEditing(null)
        }}
        onListModels={listProviderModels}
        onTest={testProvider}
      /> : null}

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
  onListModels,
  onTest,
}: {
  profile: ProviderProfile
  onClose: () => void
  onSave: (profile: ProviderProfile) => void
  onListModels: (profile: ProviderProfile) => Promise<ModelOption[]>
  onTest: (profile: ProviderProfile, model: ModelOption) => Promise<void>
}) {
  const [name, setName] = useState(profile.name)
  const [baseUrl, setBaseUrl] = useState(profile.baseUrl)
  const [apiKey, setApiKey] = useState(profile.apiKey)
  const [protocol, setProtocol] = useState<ProviderProtocol>(profile.protocol ?? 'auto')
  const [modelId, setModelId] = useState(profile.modelId ?? '')
  const [probe, setProbe] = useState(profile.probe)
  const [message, setMessage] = useState('')
  const [testing, setTesting] = useState(false)
  const [testModels, setTestModels] = useState<ModelOption[]>([])
  const [testModelId, setTestModelId] = useState('')

  const effectiveBase = providerEndpoint(baseUrl, protocol)
  const invalid = validateBaseUrl(effectiveBase)
  const missingKey = Boolean(effectiveBase && !apiKey.trim())
  const canCheck = !invalid && !missingKey
  const modified = baseUrl.trim() !== profile.baseUrl || apiKey.trim() !== profile.apiKey
    || protocol !== (profile.protocol ?? 'auto') || modelId.trim() !== (profile.modelId ?? '')
  const fields = { baseUrl: baseUrl.trim(), apiKey: apiKey.trim().replace(/^Bearer\s+/i, ''), protocol, modelId: modelId.trim() || undefined }

  const testModel = fields.modelId ? manualModelOption(fields.modelId, protocol) : testModels.find(item => item.id === testModelId)

  async function loadModels() {
    if (testing || !canCheck) return
    setTesting(true)
    setMessage('正在读取模型列表…')
    setTestModelId('')
    setTestModels([])
    try {
      const models = await onListModels({ ...profile, ...fields })
      setTestModels(models)
      setMessage(models.length ? '请选择要测试的模型。' : '服务未返回模型列表。')
    } catch (failure) {
      setMessage(failure instanceof Error ? failure.message : '读取模型列表失败。')
    } finally {
      setTesting(false)
    }
  }

  async function runTest() {
    if (testing || !canCheck || !testModel) return
    setTesting(true)
    setMessage(`正在测试 ${testModel.name}…`)
    try {
      await onTest({ ...profile, ...fields }, testModel)
      const message = `${testModel.name} 已返回测试回复。`
      setProbe({ ok: true, at: Date.now(), message, modelCount: testModels.length || 1 })
      setMessage(message)
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : '连接失败。'
      setProbe({ ok: false, at: Date.now(), message, modelCount: testModels.length || 1 })
      setMessage(message)
    } finally {
      setTesting(false)
    }
  }

  function save() {
    if (invalid) {
      setMessage(invalid)
      return
    }
    // An empty key is allowed only for the server-side endpoint, where the
    // Worker holds its own secret.
    if (missingKey) {
      setMessage('自定义接口需要填写 API Key。')
      return
    }
    onSave({
      ...profile,
      ...fields,
      name: name.trim() || (protocol !== 'auto' ? providerChoices[protocol].label : effectiveBase ? '自定义接口' : 'OpenCode Go'),
      kind: effectiveBase ? 'custom' : 'opencode-go',
      updatedAt: Date.now(),
      probe: message && probe ? probe : modified ? undefined : profile.probe,
    })
  }

  return (
    <Sheet open title={profile.name ? '编辑服务' : '添加服务'} onClose={onClose}>
      <div className="space-y-4 pb-2" onChange={() => {
        setMessage('')
        setTestModels([])
        setTestModelId('')
        setProbe(undefined)
      }}>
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
          <span className="section-label mb-1.5 block">API 协议</span>
          <select
            value={protocol}
            onChange={event => setProtocol(event.target.value as ProviderProtocol)}
            disabled={testing}
            className="h-11 w-full rounded-[11px] bg-field px-3 text-[16px]"
          >
            {Object.entries(providerChoices).map(([id, choice]) => <option key={id} value={id}>{choice.label}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="section-label mb-1.5 block">接口地址</span>
          <input
            type="url"
            value={baseUrl}
            onChange={event => setBaseUrl(event.target.value)}
            placeholder={providerChoices[protocol].base || '留空使用 OpenCode Go'}
            disabled={testing}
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
            disabled={testing}
            onChange={event => setApiKey(event.target.value)}
            autoComplete="off"
            className="h-11 w-full rounded-[11px] bg-field px-3 text-[16px] outline-none"
          />
        </label>

        <label className="block">
          <span className="section-label mb-1.5 block">模型 ID</span>
          <input
            type="text"
            value={modelId}
            onChange={event => setModelId(event.target.value)}
            placeholder="留空自动获取模型"
            maxLength={256}
            autoCapitalize="none"
            spellCheck={false}
            disabled={testing}
            className="h-11 w-full rounded-[11px] bg-field px-3 text-[16px] outline-none placeholder:text-quiet"
          />
        </label>

        {!fields.modelId ? (
          <button
            type="button"
            onClick={() => void loadModels()}
            disabled={testing || !canCheck}
            className="flex w-full items-center justify-center gap-2 rounded-[12px] bg-field py-3 text-[15px] font-medium disabled:text-quiet"
          >
            读取模型列表
          </button>
        ) : null}

        {testModels.length > 0 ? (
          <label className="block">
            <span className="section-label mb-1.5 block">测试模型</span>
            <select
              value={testModelId}
              onChange={event => {
                event.stopPropagation()
                setTestModelId(event.target.value)
                setMessage('')
              }}
              disabled={testing}
              className="h-11 w-full rounded-[11px] bg-field px-3 text-[16px]"
            >
              <option value="">请选择</option>
              {testModels.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
        ) : null}

        {fields.modelId || testModels.length > 0 ? (
          <button
            type="button"
            onClick={() => void runTest()}
            disabled={testing || !canCheck || !testModel}
            className="flex w-full items-center justify-center gap-2 rounded-[12px] bg-field py-3 text-[15px] font-medium disabled:text-quiet"
          >
            {testing && testModel ? <Icon name="refresh" size={16} className="animate-spin" /> : null}
            测试模型回复
          </button>
        ) : null}

        {message ? (
          <p role="status" className="text-[13px] leading-relaxed text-quiet">{message}</p>
        ) : null}

        <button
          type="button"
          onClick={save}
          disabled={testing}
          className="w-full rounded-[14px] bg-brand py-3.5 text-center text-[17px] text-brand-contrast active:opacity-80"
        >
          保存
        </button>
        <p className="text-[12.5px] leading-relaxed text-quiet">
          测试会发送一条简短消息，可能消耗少量 Token。服务不提供模型列表时，可手动填模型 ID。
        </p>
      </div>
    </Sheet>
  )
}
