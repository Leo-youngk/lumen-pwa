import {useEffect,useRef,useState} from 'react'
import {Sheet} from './Sheet'
import {findSources,sourceLink,sourceNote,type ScholarlySource} from '@/lib/scholarlySources'

// Mounted only on a deliberate user action; no speculative fetch or model call.
export function SourceLookup({onClose,onUse}:{onClose:()=>void;onUse:(text:string)=>void}) {
  const [query,setQuery]=useState(''); const [rows,setRows]=useState<ScholarlySource[]>([])
  const [status,setStatus]=useState(''); const [busy,setBusy]=useState(false)
  const current=useRef<AbortController|null>(null)
  useEffect(()=>()=>current.current?.abort(),[])
  async function search() {
    current.current?.abort(); const c=new AbortController(); current.current=c
    setRows([]);setStatus('');setBusy(true)
    const timer=window.setTimeout(()=>c.abort('timeout'),10_000)
    try {
      const next=await findSources(query,c.signal)
      if(current.current===c && !c.signal.aborted){setRows(next);setStatus(next.length?'':'没有匹配的书目。')}
    } catch(e) {
      if(current.current===c && (!c.signal.aborted || c.signal.reason==='timeout')) setStatus(e instanceof Error && e.message.includes('Crossref') ? e.message : '书目查询未完成；请检查网络或稍后重试。')
    } finally { clearTimeout(timer); if(current.current===c && (!c.signal.aborted || c.signal.reason==='timeout')) setBusy(false) }
  }
  return <Sheet open title="查找论文出处" onClose={onClose} size="tall">
    <p className="mb-3 text-[13px] leading-relaxed text-secondary">只把你在这里填写的关键词发给 Crossref，不发送聊天和记忆。结果是书目，不代表已核验论文结论。</p>
    <form className="flex gap-2" onSubmit={e=>{e.preventDefault();e.stopPropagation();void search()}}>
      <input aria-label="公开检索词" maxLength={180} className="min-w-0 flex-1 rounded-xl bg-field px-3 py-2 text-[16px]" value={query} onChange={e=>setQuery(e.target.value)} placeholder="公开论文题名、关键词或 DOI" />
      <button className="rounded-xl bg-brand px-3 py-2 text-brand-contrast disabled:opacity-50" disabled={busy||query.trim().length<2}>{busy?'查询中':'查询'}</button>
    </form>
    <p role="status" className="mt-2 text-[13px] text-secondary">{status}</p>
    <ul>{rows.map(s=><li key={s.doi} className="border-b border-edge py-3">
      <a href={sourceLink(s.doi)} target="_blank" rel="noopener noreferrer" className="text-[15px] font-semibold underline">{s.title}</a>
      <p className="text-[12px] text-secondary">{[s.author,s.year,s.venue].filter(Boolean).join(' · ')}</p>
      <button type="button" className="mt-2 min-h-11 text-brand" onClick={()=>onUse(sourceNote(s))}>把出处加到草稿</button></li>)}</ul>
  </Sheet>
}
