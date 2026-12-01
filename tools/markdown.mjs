/**
 * Renders the Markdown fixtures in headless Chrome and reports, per case,
 * whether literal Markdown syntax survived into the document.
 *
 * Usage: node tools/markdown.mjs [outDir] [url]
 */
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const OUT = process.argv[2] || 'D:/shots-md'
const TARGET = process.argv[3] || 'http://localhost:4173/lab/markdown.html'
const CHROME = process.env.CHROME
  || 'C:/Users/86193/AppData/Local/Google/Chrome/Application/chrome.exe'
const PORT = Number(process.env.CDP_PORT) || 9395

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
    problems.push((message.params.exceptionDetails.exception?.description || '').slice(0, 400))
  }
})
await new Promise(resolve => socket.addEventListener('open', resolve))
await send('Runtime.enable')
await send('Page.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 393, height: 900, deviceScaleFactor: 2, mobile: true })
await send('Page.navigate', { url: TARGET })
await wait(Number(process.env.WAIT_MS) || 4500)

const evaluate = async expression => {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text)
  return result.result.value
}

const report = await evaluate(`(() => {
  const out = {}
  for (const node of document.querySelectorAll('[data-case]')) {
    const id = node.getAttribute('data-case')
    const answer = node.querySelector('[data-answer]')
    const text = (answer?.textContent || '').trim()
    out[id] = {
      textLength: text.length,
      leaked: (text.match(/\\*\\*|\\$\\$|\`\`\`/g) || []),
      hasStrong: Boolean(answer?.querySelector('strong')),
      hasEm: Boolean(answer?.querySelector('em')),
      hasTable: Boolean(answer?.querySelector('table')),
      hasPre: Boolean(answer?.querySelector('pre')),
      hasKatex: Boolean(answer?.querySelector('.katex')),
      hasBlockquote: Boolean(answer?.querySelector('blockquote')),
      hasList: Boolean(answer?.querySelector('ul, ol')),
      sample: text.slice(0, 80),
      proseCount: node.querySelectorAll('.lumen-prose').length,
      uiBlocks: node.querySelectorAll('[data-generative-block]').length,
    }
  }
  return out
})()`)

const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
await writeFile(join(OUT, 'markdown.png'), Buffer.from(data, 'base64'))

console.log(JSON.stringify({ report, problems }, null, 2))
socket.close()
chrome.kill()
