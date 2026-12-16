/**
 * Drive a real Chrome through the login form and capture what actually happens.
 * Prints every network request/response for /api/auth/login plus console errors.
 */
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9444
const TARGET_URL = process.argv[2] ?? 'http://localhost:5173/login'
const LOGIN = process.argv[3] ?? 'exp01'
const PASSWORD = process.argv[4] ?? process.env.STUDYFLOW_DEMO_PASSWORD ?? ''

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitForTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`)
      const list = await res.json()
      const page = list.find((t) => t.type === 'page')
      if (page?.webSocketDebuggerUrl) return page
    } catch {
      /* retry */
    }
    await sleep(250)
  }
  throw new Error('CDP not ready')
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl)
  let id = 0
  const pending = new Map()
  const handlers = []
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
    } else if (msg.method) {
      handlers.forEach((h) => h(msg))
    }
  })
  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', res)
    ws.addEventListener('error', () => rej(new Error('ws error')))
  })
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const msgId = ++id
      pending.set(msgId, { resolve: res, reject: rej })
      ws.send(JSON.stringify({ id: msgId, method, params }))
    })
  return { ready, send, on: (h) => handlers.push(h), close: () => ws.close() }
}

async function main() {
  const profile = join(process.cwd(), '.data', 'chrome-debug-profile')
  rmSync(profile, { recursive: true, force: true })

  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  const target = await waitForTarget()
  const cdp = connect(target.webSocketDebuggerUrl)
  await cdp.ready

  const requests = new Map()

  cdp.on((msg) => {
    if (msg.method === 'Network.requestWillBeSent') {
      const { requestId, request } = msg.params
      if (request.url.includes('/api/')) {
        requests.set(requestId, { url: request.url, method: request.method, reqHeaders: request.headers })
      }
    }
    if (msg.method === 'Network.responseReceived') {
      const entry = requests.get(msg.params.requestId)
      if (entry) {
        entry.status = msg.params.response.status
        entry.respHeaders = msg.params.response.headers
      }
    }
    if (msg.method === 'Network.loadingFailed') {
      const entry = requests.get(msg.params.requestId)
      if (entry) entry.failed = msg.params.errorText
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      console.log('  [console.error]', msg.params.args.map((a) => a.value ?? a.description).join(' '))
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      console.log('  [exception]', msg.params.exceptionDetails.text)
    }
  })

  await cdp.send('Network.enable')
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')

  console.log(`\n打开 ${TARGET_URL}`)
  await cdp.send('Page.navigate', { url: TARGET_URL })
  await sleep(2500)

  const state = await cdp.send('Runtime.evaluate', {
    expression: `({ url: location.href, hasRoot: !!document.getElementById('root'), bodyText: document.body.innerText.slice(0,200) })`,
    returnByValue: true,
  })
  console.log('页面状态:', JSON.stringify(state.result.value))

  // Fill the form the way a user would, then submit.
  console.log(`\n填写表单：${LOGIN} / ****`)
  const fill = await cdp.send('Runtime.evaluate', {
    expression: `
      (() => {
        const inputs = [...document.querySelectorAll('input')];
        if (inputs.length < 2) return { error: '找不到输入框', count: inputs.length };
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(inputs[0], ${JSON.stringify(LOGIN)});
        inputs[0].dispatchEvent(new Event('input', { bubbles: true }));
        setter.call(inputs[1], ${JSON.stringify(PASSWORD)});
        inputs[1].dispatchEvent(new Event('input', { bubbles: true }));
        return { filled: inputs.length };
      })()
    `,
    returnByValue: true,
  })
  console.log('填写结果:', JSON.stringify(fill.result.value))

  await cdp.send('Runtime.evaluate', {
    expression: `document.querySelector('form').requestSubmit(); true`,
    returnByValue: true,
  })
  await sleep(3000)

  console.log('\n=== /api 请求 ===')
  for (const [, e] of requests) {
    console.log(`${e.method} ${e.url.replace('http://127.0.0.1:5173', '')} -> ${e.status ?? e.failed ?? '?'}`)
    console.log(`   发出的 Origin: ${e.reqHeaders?.Origin ?? e.reqHeaders?.origin ?? '(无)'}`)
  }

  const after = await cdp.send('Runtime.evaluate', {
    expression: `({ url: location.href, text: document.body.innerText.slice(0,400) })`,
    returnByValue: true,
  })
  console.log('\n提交后页面:', JSON.stringify(after.result.value))

  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
  const { writeFileSync } = await import('node:fs')
  writeFileSync(join(process.cwd(), 'evidence', 'usability', 'debug-login.png'), Buffer.from(shot.data, 'base64'))
  console.log('\n截图: evidence/usability/debug-login.png')

  cdp.close()
  chrome.kill()
}

main().catch((e) => {
  console.error('FAILED:', e.message)
  process.exit(1)
})
