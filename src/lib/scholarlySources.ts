// Crossref exposes publisher-deposited metadata, not verified claims or full text.
// Only user-entered public keywords travel to a fixed host (never chat, memory, or cookies).
export interface ScholarlySource { title: string; doi: string; author: string; year?: number; venue: string }
function label(v: unknown, n: number): string {
  return typeof v === 'string' ? v.slice(0, n * 3).replace(/<[^>]*>/g, '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0,n) : ''
}
export function asSources(raw: unknown): ScholarlySource[] {
  const items = (raw as {message?:{items?:unknown}})?.message?.items
  if (!Array.isArray(items)) throw new Error('Crossref 返回的书目格式无法识别。')
  const seen = new Set<string>()
  return items.slice(0, 6).flatMap(item => {
    if (!item || typeof item !== 'object') return []
    const doi = label(item.DOI, 240); const title = label(item.title?.[0], 360)
    if (!/^10\.\d{4,9}\/\S+$/i.test(doi) || !title || seen.has(doi.toLowerCase())) return []
    seen.add(doi.toLowerCase())
    const year = item.published?.['date-parts']?.[0]?.[0]
    const names = Array.isArray(item.author) ? item.author.slice(0,3).map((a: {given?:string;family?:string;name?:string})=> a && (label(a.family,50) || label(a.name,50))).filter(Boolean) : []
    return [{ title, doi, year: Number.isInteger(year) && year > 0 && year < 3000 ? year : undefined,
      author: names.join('、'), venue: label(item['container-title']?.[0],100) }]
  })
}
export function sourceLink(doi: string): string {
  return 'https://doi.org/' + doi.split('/').map(encodeURIComponent).join('/')
}
export function sourceNote(s:ScholarlySource): string {
  return '出处（Crossref 书目元数据，未读取或核验全文）：' + JSON.stringify({title:s.title, author:s.author, year:s.year, publication:s.venue, doi:s.doi, url:sourceLink(s.doi)})
}
export async function findSources(query:string,signal:AbortSignal):Promise<ScholarlySource[]> {
  const q = query.trim()
  if (q.length < 2 || q.length > 180) throw new Error('请输入 2 至 180 字的公开题名、DOI 或关键词。')
  const url = new URL('https://api.crossref.org/works')
  url.search = new URLSearchParams({'query.bibliographic':q,rows:'5',select:'title,author,DOI,published,container-title'}).toString()
  const response = await fetch(url,{signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store'})
  if (!response.ok) throw new Error(response.status === 429 ? 'Crossref 暂时限流，请稍后再查。' : '书目服务暂不可用。')
  return asSources(await response.json())
}
