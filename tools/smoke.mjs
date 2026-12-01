/**
 * Smoke check: render the app in headless Chrome, sign in against the mock API,
 * send a message, and walk the new screens while collecting console errors.
 *
 * Usage: node tools/smoke.mjs [outDir]
 */
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const OUT = process.argv[2] || 'D:/shots'
const CHROME = process.env.CHROME
  || 'C:/Users/86193/AppData/Local/Google/Chrome/Application/chrome.exe'
const PORT = Number(process.env.CDP_PORT) || 9391
const BASE = 'http://localhost:4173'
const TOKEN = 'local-test-only'

await mkdir(OUT, { recursive: true })

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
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
    problems.push('console.error: ' + message.params.args.map(a => a.value ?? a.description ?? '').join(' ').slice(0, 400))
  }
  if (message.method === 'Runtime.exceptionThrown') {
    problems.push('exception: ' + (message.params.exceptionDetails.exception?.description
      || message.params.exceptionDetails.text).slice(0, 400))
  }
})
await new Promise(resolve => socket.addEventListener('open', resolve))

await send('Runtime.enable')
await send('Page.enable')

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ' ' + expression)
  return result.result.value
}

async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(OUT, name + '.png'), Buffer.from(data, 'base64'))
  return name
}

async function clickText(text, { exact = true } = {}) {
  return evaluate(`(() => {
    const nodes = [...document.querySelectorAll('button, a, [role="button"]')]
    const needle = ${JSON.stringify(text)}
    const target = nodes.find(node => {
      const label = (node.innerText || '').trim()
      return ${exact ? 'label === needle' : 'label.startsWith(needle) || label.includes(needle)'}
    })
    if (!target) return false
    target.click()
    return true
  })()`)
}

async function typeInto(selector, value) {
  return evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)})
    if (!field) return false
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      ?? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(field, ${JSON.stringify(value)})
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new Event('change', { bubbles: true }))
    return true
  })()`)
}

const report = {}
try {
  await send('Emulation.setDeviceMetricsOverride', { width: 393, height: 852, deviceScaleFactor: 2, mobile: true })
  await send('Page.navigate', { url: BASE + '/' })
  await wait(7000)

  report.signInVisible = await evaluate('document.body.innerText.includes("进入 Lumen")')
  await shot('01-signin')

  // Sign in through the real form so the session cookie is set.
  const tokenField = await evaluate(`(() => {
    const field = document.querySelector('input[type="password"]') || document.querySelector('input')
    if (!field) return false
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    setter.call(field, ${JSON.stringify(TOKEN)})
    field.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  report.tokenFilled = tokenField
  await wait(200)
  report.submitted = await clickText('进入')
  await wait(3500)
  report.homeVisible = await evaluate('document.body.innerText.includes("有什么可以帮你")')
  await shot('02-home')

  // Send a message and wait for the mock stream.
  const composer = await evaluate(`(() => {
    const field = document.querySelector('textarea')
    if (!field) return false
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
    setter.call(field, '用一个图表对比四个行业的 ROIC')
    field.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`)
  report.composerFilled = composer
  await wait(300)
  await evaluate(`(() => {
    const button = document.querySelector('button[aria-label="发送"]')
    if (button) button.click()
    return Boolean(button)
  })()`)
  await wait(4000)
  report.answered = await evaluate('document.body.innerText.length > 120')
  report.contextRing = await evaluate('Boolean(document.querySelector(\'button[aria-label^="上下文"]\'))')
  report.modelEntry = await evaluate('Boolean(document.querySelector(\'button[aria-label="选择模型"]\'))')
  // The model selector must appear exactly once per screen.
  report.modelEntryCount = await evaluate('document.querySelectorAll(\'button[aria-label="选择模型"]\').length')
  report.modelNameShown = await evaluate('document.body.innerText.includes("DeepSeek") || document.body.innerText.includes("deepseek")')
  await shot('03-chat')

  // Context sheet (lazily loaded).
  await evaluate(`(() => {
    const ring = document.querySelector('button[aria-label^="上下文"]')
    if (ring) ring.click()
    return Boolean(ring)
  })()`)
  await wait(1200)
  report.contextSheet = await evaluate('document.body.innerText.includes("上下文管理")')
  report.contextSheetCompaction = await evaluate('/手动\\s*compact/i.test(document.body.innerText)'
    + ' && document.body.innerText.includes("保留最近轮次")')
  await shot('04-context')
  await evaluate('document.body.innerText.includes("上下文管理") && [...document.querySelectorAll("button")].find(b => b.getAttribute("aria-label") === "关闭")?.click()')
  await wait(600)

  // Options → branch map (lazy route).
  await evaluate(`(() => {
    const more = document.querySelector('button[aria-label="更多"]')
    if (more) more.click()
    return Boolean(more)
  })()`)
  await wait(600)
  report.optionsSheet = await evaluate('document.body.innerText.includes("对话选项")')
  await clickText('对话分支')
  await wait(1500)
  report.branchMap = await evaluate('document.body.innerText.includes("对话分支")')
  await shot('05-branch')
  await evaluate(`(() => {
    const close = [...document.querySelectorAll('button[aria-label="关闭"]')].pop()
    if (close) close.click()
    return true
  })()`)
  await wait(600)

  // Settings route.
  await evaluate(`(() => {
    const menu = document.querySelector('button[aria-label="打开对话列表"]')
    if (menu) menu.click()
    return Boolean(menu)
  })()`)
  await wait(800)
  await clickText('设置')
  await wait(1800)
  report.settingsVisible = await evaluate('document.body.innerText.includes("设置")')
  report.generativeSetting = await evaluate('document.body.innerText.includes("生成式界面")')
  report.providerRow = await evaluate('document.body.innerText.includes("模型服务")')
  await shot('06-settings')

  await clickText('模型服务', { exact: false })
  await wait(1500)
  report.providerSheet = await evaluate('document.body.innerText.includes("每个服务单独保存地址")')
  await shot('07-provider')
  await evaluate(`(() => { [...document.querySelectorAll('button[aria-label="关闭"]')].pop()?.click(); return true })()`)
  await wait(600)

  // Usage screen.
  await evaluate(`(() => {
    const row = [...document.querySelectorAll('button')].find(b => (b.innerText || '').trim().startsWith('用量与性能'))
    if (row) row.click()
    return Boolean(row)
  })()`)
  await wait(1500)
  report.usageVisible = await evaluate('document.body.innerText.includes("用量与性能")')
  await shot('08-usage')
} catch (error) {
  report.failure = error.message
} finally {
  report.problems = problems
  console.log(JSON.stringify(report, null, 2))
  socket.close()
  chrome.kill()
}
