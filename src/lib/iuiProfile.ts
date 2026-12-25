/**
 * Lumen's local-only profile of Open IUI 0.5. Reuse the actual parser;
 * never hand disallowed nodes to Surface.update/start, even mid-stream.
 * The upstream expression evaluator and URL/CSS guards remain in force.
 */
import { parse, type Expr, type Node } from '@open-intelligent-ui/core'

const tags = new Set(('state derive box row grid grid-item card text title badge icon divider spacer list list-item ' +
  'p b strong i em sup sub br hr span div small label code blockquote ul ol li h1 h2 h3 h4 h5 h6 details summary ' +
  'table thead tbody tr th td svg g path circle ellipse rect line polyline polygon tspan desc ' +
  'PhaseControl Chart Stat Number DataTable Button Slider SliderControl SliderTrack SliderIndicator SliderThumb ' +
  'Tabs TabsList TabsTab TabsPanel SegmentedControl SegmentedControlIndicator SegmentedControlItem ' +
  'Checkbox CheckboxIndicator Switch SwitchThumb Accordion AccordionItem AccordionHeader AccordionTrigger AccordionPanel').split(' '))
const attrs = new Set(('aria-label aria-hidden role title key show gap align justify wrap direction columns minColumnWidth ' +
  'span size weight color variant level tabular name label value values checked disabled type min max step unit ' +
  'format delta data x y height width stacked horizontal legend labels digits currency names columns ' +
  'orientation defaultValue multiple collapsible bind:value bind:checked on:click ' +
  'viewBox preserveAspectRatio x1 x2 y1 y2 cx cy r rx ry d points transform fill stroke stroke-width strokeWidth ' +
  'opacity fill-opacity stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray ' +
  'text-anchor dominant-baseline font-size vector-effect motion').split(' '))
const pure = new Set('min max sum avg round floor ceil abs clamp lerp num currency percent compact len'.split(' '))
const actions = new Set(['reset', 'send', 'copy', 'toast', 'open'])
const reserved = new Set(['__proto__', 'constructor', 'prototype', 'window', 'document', 'globalThis', 'event', 'this'])
const nameOk = (name: string) => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) && !reserved.has(name)
const maxBytes = 24 * 1024
const maxRenderedNodes = 480
const reject = (reason: string): never => { throw Error(reason) }
function numberLiteral(e: Expr | undefined): number | undefined {
  return e?.type === 'Literal' && typeof e.value === 'number' && Number.isFinite(e.value) ? e.value : undefined
}
/** A loop must show its bound in source, never assume a runtime state value or server promise. */
function listBound(expr: Expr): number | undefined {
  if (expr.type === 'Array' && expr.items.every(item => item.type !== 'Spread')) return expr.items.length
  if (expr.type !== 'Call' || expr.args.some(arg => arg.type === 'Spread')) return undefined
  const args = expr.args as Expr[], callee = expr.callee
  if (callee.type === 'Ident' && callee.name === 'range' && args.length === 1) return numberLiteral(args[0])
  if (callee.type === 'Member' && !callee.computed && callee.property === 'slice' && args.length === 2 &&
      numberLiteral(args[0]) === 0) return numberLiteral(args[1])
  return undefined
}
const bounded = (bound: number | undefined): bound is number =>
  typeof bound === 'number' && Number.isInteger(bound) && bound >= 0 && bound <= 64

export function iuiProfileIssue(source: string, streaming: boolean): string | null {
  if (source.length > maxBytes || new TextEncoder().encode(source).length > maxBytes) return '内容超过单块大小限制'
  try {
    const doc = parse(source, { streaming })
    if (doc.diagnostics.some(d => d.code === 'blocked-tag')) return '含有不支持的活动内容'
    let count = 0, ops = 0
    function expr(e: Expr, effects = false, depth = 0): void {
      if (depth > 32 || ++ops > 2000) reject('计算过于复杂')
      const sub = (x: Expr) => expr(x, false, depth + 1)
      switch (e.type) {
        case 'Literal': return
        case 'Ident': if (!nameOk(e.name) || actions.has(e.name)) reject('标识符不受支持'); return
        case 'Array':
          for (const i of e.items) { if (i.type === 'Spread') throw Error('不支持展开表达式'); sub(i) }
          if (e.items.length > 64) reject('数据集过大')
          return
        case 'Object':
          for (const p of e.props) {
            if (p.type !== 'Prop' || p.computed || typeof p.key !== 'string' || reserved.has(p.key)) throw Error('不支持动态对象键')
            sub(p.value)
          }
          return
        case 'Template': e.exprs.forEach(sub); return
        case 'Unary': if (e.op === 'await') reject('不支持异步调用'); sub(e.arg); return
        case 'Binary': case 'Logical': sub(e.left); sub(e.right); return
        case 'Cond': sub(e.test); sub(e.then); sub(e.else); return
        case 'Member':
          if (typeof e.property === 'string' && reserved.has(e.property)) reject('成员不受支持')
          if (typeof e.property !== 'string') sub(e.property)
          sub(e.object); return
        case 'Call': {
          const f = e.callee
          const mathCall = f.type === 'Member' && f.object.type === 'Ident' && f.object.name === 'Math' && !f.computed &&
            typeof f.property === 'string' && /^(abs|sin|cos|tan|atan2|sqrt|pow|hypot|exp|log|min|max|floor|ceil|round)$/.test(f.property)
          if (!mathCall && !bounded(listBound(e)) && !(f.type === 'Ident' && (pure.has(f.name) || (effects && actions.has(f.name))))) reject('不支持这个调用或集合长度')
          if (f.type !== 'Ident') sub(f)
          for (const a of e.args) { if (a.type === 'Spread') throw Error('不支持展开参数'); sub(a) }
          return
        }
        case 'Assign': case 'Update':
          if (!effects || e.target.type !== 'Ident') reject('只能由点击修改本地状态')
          sub(e.target); if (e.type === 'Assign') sub(e.value); return
        case 'Block': if (!effects) reject('不支持计算块'); e.body.forEach(x => expr(x, true, depth + 1)); return
        default: reject('表达式不在本地教学范围内')
      }
    }
    function visit(nodes: Node[], depth: number, multiplicity: number): void {
      if (depth > 24) reject('嵌套层数过深')
      for (const n of nodes) {
        count += multiplicity
        if (count > maxRenderedNodes) reject('图形或重复内容超出显示预算')
        switch (n.type) {
          case 'text': break
          case 'expr': case 'const': expr(n.expr); break
          case 'if':
            for (const b of n.branches) { if (b.test) expr(b.test); visit(b.children, depth + 1, multiplicity) }
            break
          case 'each': {
            const b = listBound(n.list)
            if (!bounded(b)) throw Error('循环需要明确上限，如 items.slice(0, 12)')
            expr(n.list); if (n.key) expr(n.key)
            visit(n.children, depth + 1, multiplicity * Math.max(1, b))
            if (n.empty) visit(n.empty, depth + 1, multiplicity)
            break
          }
          case 'element':
            if (!tags.has(n.name)) reject('组件不在本地教学范围内：' + n.name.slice(0, 40))
            for (const a of n.attrs) {
              const decl = n.name === 'state' || n.name === 'derive'
              if (decl ? !nameOk(a.name) || actions.has(a.name) || pure.has(a.name) || ['Math', 'range'].includes(a.name) : !attrs.has(a.name)) reject('属性不在本地教学范围内：' + a.name.slice(0, 40))
              if (a.name === 'on:click' && !['Button', 'button', 'card'].includes(n.name)) reject('动作需要显式的按钮')
              if (a.value.kind === 'expr') expr(a.value.expr, !decl && a.name === 'on:click')
              if (a.value.kind === 'template') for (const p of a.value.parts) if (typeof p !== 'string') expr(p)
            }
            visit(n.children, depth + 1, multiplicity)
        }
      }
    }
    visit(doc.children, 0, 1)
    return null
  } catch (err) {
    return err instanceof Error ? err.message.slice(0, 140) : '无法安全解析'
  }
}
