import { useCallback, useEffect, useState } from 'react'
import { KINDS, MEMORY_KEY, changeVault, loadVault, setGrant, stale, upsert, type Memory, type MemoryKind, type Source } from '@/lib/personalMemory'
import { useLumen } from '@/state/LumenContext'
import { providerHeadersFor } from '@/lib/providers'
import { List, Row } from './List'
import { Sheet } from './Sheet'

export type MemorySeed = { text: string; source: Source; topic?: string; kind?: MemoryKind }
const btn = 'min-h-11 rounded-xl px-3 text-[14px] text-brand-ink active:opacity-60'
const field = 'w-full rounded-xl bg-field px-3 py-2 text-[16px]'

export function MemoryEditor({open,onClose,existing,seed,onSaved}: {open:boolean; onClose:()=>void; existing?:Memory; seed?:MemorySeed; onSaved?:()=>void}) {
  const [topic,setTopic] = useState(existing?.topic ?? seed?.topic ?? '')
  const [note,setNote] = useState(existing?.note ?? seed?.text.slice(0,360) ?? '')
  const [kind,setKind] = useState<MemoryKind>(existing?.kind ?? seed?.kind ?? (seed ? 'question' : 'preference'))
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const save = async () => {
    if (busy) return
    setBusy(true)
    try {
      await changeVault(v=>{
        if (existing && v.entries.find(e=>e.id===existing.id)?.updatedAt !== existing.updatedAt) throw Error('其他窗口已修改这条记忆，请关闭后重新打开。')
        return upsert(v, { id: existing?.id, topic, note, kind, source: existing?.source ?? seed?.source })
      })
      onSaved?.();onClose()
    } catch (e) { setError(e instanceof Error ? e.message : '无法保存本机记忆。') } finally {setBusy(false)}
  }
  return <Sheet open={open} title={existing ? '修改记忆' : '留下线索'} onClose={onClose} size="tall">
    <div className="space-y-3 pb-3">
      <label className="block">用途<select aria-label="记忆用途" value={kind} onChange={e=>setKind(e.target.value as MemoryKind)} className={field}>{Object.entries(KINDS).map(([k,label])=><option key={k} value={k}>{label}</option>)}</select></label>
      <label className="block">相关主题<input aria-label="相关主题" maxLength={48} value={topic} onChange={e=>setTopic(e.target.value)} placeholder="例如：背压、摩擦；支持多个词" className={field}/></label>
      <label className="block">以后值得参考的内容<textarea aria-label="记忆内容" rows={4} maxLength={360} value={note} onChange={e=>setNote(e.target.value)} placeholder="例如：我能解释背压密封，但还不能独立推导摩擦损失。" className={field}/></label>
      <p className="text-[13px] text-quiet">{seed || existing?.source ? '来源：你的对话发言。仅保存上面确认的摘记，不复制整段历史。' : '来源：手动记录。'} 仅存本设备，授权前不随问题发送。</p>
      <button type="button" className={btn} disabled={!topic.trim() || !note.trim() || busy} onClick={()=>void save()}>保存到本机</button>
      {error && <p role="alert">{error}</p>}
    </div>
  </Sheet>
}

export function MemorySettings() {
  const {model, activeProvider, settings, conversations} = useLumen()
  const scope = activeProvider?.id ?? 'legacy'
  const [open,setOpen] = useState(false)
  const [editor,setEditor] = useState<Memory|'new'|null>(null)
  const [vault,setVault] = useState<ReturnType<typeof loadVault>|null>(null)
  const [error,setError] = useState('')
  const [target,setTarget] = useState<{origin:string;fingerprint:string}|null>(null)
  const [sourceEntry,setSourceEntry] = useState<string|null>(null)
  const [toRemove,setToRemove] = useState<string|null>(null)
  const reload = useCallback(()=>{
    try { setVault(loadVault());setError('') } catch { setVault(null);setError('本机记忆不可读取；不会覆盖或发送原有数据。') }
  },[])
  useEffect(()=>{
    reload()
    const sync = (e:StorageEvent)=>{ if (e.key === MEMORY_KEY || !e.key) reload() }
    window.addEventListener('storage',sync)
    window.addEventListener('lumen:personal-memory',reload)
    return ()=>{ window.removeEventListener('storage',sync);window.removeEventListener('lumen:personal-memory',reload) }
  },[reload])
  useEffect(()=>{
    setTarget(null)
    if (!open || !model) return
    const ctrl = new AbortController()
    const headers = activeProvider ? providerHeadersFor(activeProvider) : {'X-Api-Base':settings.apiBaseUrl, 'X-Api-Key':settings.apiKey}
    fetch('/api/memory-target',{method:'GET',credentials:'same-origin',headers,signal:ctrl.signal,cache:'no-store',redirect:'error'})
      .then(async r=>r.ok? r.json():null).then(v=>{if (!ctrl.signal.aborted && v?.origin && /^[a-f0-9]{64}$/.test(v.fingerprint)) setTarget(v)})
      .catch(()=>{})
    return ()=>ctrl.abort()
  },[open,model,activeProvider,settings.apiBaseUrl,settings.apiKey])
  const update = async (fn:Parameters<typeof changeVault>[0]) => {
    try { await changeVault(fn) } catch (e) { setError(e instanceof Error ? e.message : '保存失败。') }
  }
  const authorized = Boolean(target && vault?.grant?.fingerprint === target.fingerprint && vault?.grant?.scope === scope && vault?.grant?.model === model)
  return <>
    <List header="个人理解"><Row label="记忆与学习线索" value={vault?.entries.length ? `${vault.entries.length} 条` : '本机'} onClick={()=>setOpen(true)}/></List>
    <Sheet open={open} size="tall" title="记忆与学习线索" onClose={()=>setOpen(false)}>
      <div className="space-y-3 pb-3">
        <p className="text-[13px] text-secondary">不会从历史里自动给你贴标签。本机保存你确认的偏好、问题和学习证据。相关主题才会被选中，每次最多 3 条。清理站点数据会删除本机记忆。</p>
        <label className="flex min-h-11 items-center gap-3 text-[15px]"><input type="checkbox" checked={vault?.suggest===true} disabled={!vault} onChange={e=>{const checked=e.target.checked;void update(v=>({...v,suggest:checked}))}}/>让模型顺带提议学习线索</label>
        <p className="text-[13px] text-quiet">只在普通回答里提出建议，需引用你本轮说过的话，确认后才记住；没有后台模型调用。已发送给模型的内容可能进入它的会话历史，删除本机记忆不会撤回这些请求。</p>
        {vault?.grant && <div className="text-[13px]">已允许：{vault.grant.origin} · {vault.grant.model} <button type="button" className={btn} onClick={()=>void update(v=>setGrant(v,null))}>停止使用记忆</button></div>}
        {!authorized && (target && model ? <button type="button" className={btn} onClick={()=>void update(v=>setGrant(v,{scope,model,...target}))}>允许将相关记忆发给 {target.origin} · {model}</button> : <p className="text-[13px] text-quiet">当前模型接收方未确认，仅可在本机保存。</p>)}
        <button type="button" disabled={!vault} className={btn} onClick={()=>setEditor('new')}>新增一条</button>
        {(vault?.entries ?? []).map(e=><div className="border-t border-(--separator) pt-2" key={e.id}>
          <p className="text-[16px] font-medium">{e.topic} <small className="text-quiet">{KINDS[e.kind]}</small></p>
          <p className="whitespace-pre-wrap break-words text-[15px]">{e.note}</p>
          <p className="text-[12px] text-quiet">{e.source ? '对话摘记' : '手动记录'} · {new Date(e.updatedAt).toLocaleDateString()}{stale(e)? ' · 已过期，不参与召回':''}</p>
          {e.source && <button type="button" className={btn} aria-expanded={sourceEntry===e.id} onClick={()=>setSourceEntry(sourceEntry===e.id?null:e.id)}>查看来源</button>}
          {sourceEntry===e.id && e.source && <p className="whitespace-pre-wrap break-words text-[13px] text-secondary">{conversations.find(c=>c.id===e.source!.conversationId)?.messages.find(m=>m.id===e.source!.messageId && m.role==='user')?.content.slice(0,360) || '原发言已不在本机对话中。可单独删除这条记忆。'}</p>}
          <button type="button" className={btn} onClick={()=>setEditor(e)}>修改</button><button type="button" className={btn} onClick={()=>{if(toRemove!==e.id){setToRemove(e.id);return} void update(v=>({...v,entries:v.entries.filter(i=>i.id!==e.id)}));setToRemove(null)}}>{toRemove===e.id?'确认删除':'删除'}</button>
        </div>)}
        {error && <p role="alert">{error}</p>}
      </div>
    </Sheet>
    {editor && <MemoryEditor key={editor==='new'?'new':editor.id} open existing={editor==='new'?undefined:editor} onClose={()=>setEditor(null)}/>}
  </>
}
