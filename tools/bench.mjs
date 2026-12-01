/**
 * Runs the streaming render benchmark in headless Chrome and prints the table.
 *
 * Usage: node tools/bench.mjs [url]
 */
import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const TARGET = process.argv[2] || 'http://localhost:4173/lab/bench.html'
const CHROME = process.env.CHROME
  || 'C:/Users/86193/AppData/Local/Google/Chrome/Application/chrome.exe'
const PORT = Number(process.env.CDP_PORT) || 9397
const OUT = 'D:/shots-bench'
const CPU_THROTTLE = Number(process.env.CPU || 4)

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
  if (message.method === 'Runtime.exceptionThrown') {
    problems.push((message.params.exceptionDetails.exception?.description || '').slice(0, 300))
  }
})
await new Promise(resolve => socket.addEventListener('open', resolve))
await send('Runtime.enable')
await send('Page.enable')
// A mid-range phone is roughly 4× slower per core than this desktop.
await send('Emulation.setCPUThrottlingRate', { rate: CPU_THROTTLE })
await send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 2, mobile: true })
await send('Page.navigate', { url: TARGET })
await wait(9000)

const evaluate = async expression => {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
  return result.result.value
}

let out = ''
for (let attempt = 0; attempt < 120; attempt++) {
  await wait(500)
  out = await evaluate('window.__benchRows ? JSON.stringify(window.__benchRows) : ""')
  if (out) break
}

console.log(`CPU throttle ${CPU_THROTTLE}x`)
if (out) {
  const rows = JSON.parse(out)
  const pad = (value, width) => String(value).padEnd(width)
  console.log(pad('scenario', 24) + pad('p50', 8) + pad('p95', 8) + pad('max', 8) + 'n')
  for (const row of rows) {
    console.log(pad(row.label, 24) + pad(row.p50.toFixed(1), 8) + pad(row.p95.toFixed(1), 8)
      + pad(row.max.toFixed(1), 8) + row.samples)
  }
  const single = rows.find(row => row.label.startsWith('1 条消息 · 400'))
  const many = rows.find(row => row.label.startsWith('400 条消息 · 400'))
  if (single && many) {
    const ratio = many.p50 / Math.max(0.001, single.p50)
    console.log(`\nlist isolation: 400 messages cost ${ratio.toFixed(2)}× one message`)
  }
} else {
  console.log('没有拿到结果')
}
if (problems.length) console.log('problems:\n' + problems.join('\n'))
socket.close()
chrome.kill()
