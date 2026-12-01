/**
 * Header layout check.
 *
 * Renders the chat header at phone and desktop widths and reports the computed
 * geometry, so a cramped or overflowing top bar is caught without a device.
 *
 * Usage: node tools/header.mjs [outDir]
 */
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const OUT = process.argv[2] || 'D:/shots-header'
const CHROME = process.env.CHROME
  || 'C:/Users/86193/AppData/Local/Google/Chrome/Application/chrome.exe'
const PORT = Number(process.env.CDP_PORT) || 9393
const BASE = 'http://localhost:4173'
const TOKEN = 'local-test-only'

await mkdir(OUT, { recursive: true })

const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${join(OUT, '.profile')}`,
  '--no-first-run', '--disable-gpu', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' })

let wsUrl
for (let attempt = 0; attempt < 60; attempt++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
    const page = list.find(item => item.type === 'page')
    if (page?.webSocketDebuggerUrl) { wsUrl = page.webSocketDebuggerUrl; break }
  } catch {}
  await wait(250)
}
if (!wsUrl) { chrome.kill(); throw new Error('Chrome 没有暴露调试端口') }

const socket = new WebSocket(wsUrl)
const pending = new Map()
const problems = []
let seq = 0
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
}
socket.addEventListener('message', event => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id)
    pending.delete(message.id)
    message.error ? reject(new Error(message.error.message)) : resolve(message.result)
    return
  }
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
    problems.push(message.params.args.map(a => a.value ?? a.description ?? '').join(' ').slice(0, 300))
  }
  if (message.method === 'Runtime.exceptionThrown') {
    problems.push((message.params.exceptionDetails.exception?.description || '').slice(0, 300))
  }
})
await new Promise(resolve => socket.addEventListener('open', resolve))
await send('Runtime.enable')
await send('Page.enable')

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
  return result.result.value
}
async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(OUT, name + '.png'), Buffer.from(data, 'base64'))
}

const report = {}
try {
  await send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 2, mobile: true })
  await send('Page.navigate', { url: BASE + '/' })
  await wait(6000)

  await evaluate(`(() => {
    const field = document.querySelector('input[type="password"]') || document.querySelector('input')
    if (!field) return false
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      .call(field, ${JSON.stringify(TOKEN)})
    field.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  await wait(200)
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(n => (n.innerText || '').trim() === '进入')
    if (b) b.click()
    return Boolean(b)
  })()`)
  await wait(4000)

  const probe = `(() => {
    const bar = document.querySelector('header')
    if (!bar) return { missing: true }
    const cells = [...bar.children]
    const rect = node => { const r = node.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height) } }
    const modelButton = bar.querySelector('button[aria-label="选择模型"]')
    const ring = bar.querySelector('button[aria-label^="上下文"]')
    const center = cells[1]
    const centerRect = center.getBoundingClientRect()
    const centreChildren = [...center.querySelectorAll('button')].map(rect)
    return {
      barHeight: Math.round(bar.getBoundingClientRect().height),
      viewport: window.innerWidth,
      leading: cells[0] ? rect(cells[0]) : null,
      center: rect(center),
      trailing: cells[2] ? rect(cells[2]) : null,
      model: modelButton ? { ...rect(modelButton), text: modelButton.innerText.trim(), scrollW: modelButton.scrollWidth, clientW: modelButton.clientWidth } : null,
      ring: ring ? { ...rect(ring), label: ring.getAttribute('aria-label') } : null,
      children: centreChildren,
      overflowLeft: centreChildren.some(c => c.x < centerRect.x - 1),
      overflowRight: centreChildren.some(c => c.x + c.w > centerRect.x + centerRect.width + 1),
      // The whole bar must not push the document wider than the viewport.
      docWidth: document.documentElement.scrollWidth,
    }
  })()`

  report.phone = await evaluate(probe)
  await shot('01-header-393')

  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 2, mobile: true })
  await wait(600)
  report.narrow = await evaluate(probe)
  await shot('02-header-320')

  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await wait(600)
  report.desktop = await evaluate(probe)
  await shot('03-header-1440')

  // A conversation with a long model name must still truncate, not push.
  await send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 2, mobile: true })
  await wait(400)
  await evaluate(`(() => {
    const field = document.querySelector('textarea')
    if (!field) return false
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, '你好')
    field.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  await wait(300)
  await evaluate(`(() => {
    const b = document.querySelector('button[aria-label="发送"]')
    if (b) b.click()
    return Boolean(b)
  })()`)
  await wait(3500)
  report.chat = await evaluate(probe)
  await shot('04-header-chat')
} catch (error) {
  report.failure = error.message
} finally {
  report.problems = problems
  console.log(JSON.stringify(report, null, 2))
  socket.close()
  chrome.kill()
}
