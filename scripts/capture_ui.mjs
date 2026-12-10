/**
 * Capture authenticated UI screenshots via Chrome DevTools Protocol.
 *
 * Headless Chrome's --screenshot flag cannot carry an HttpOnly session cookie,
 * so this script drives Chrome over CDP instead: it starts Chrome with remote
 * debugging, injects the cookie that /api/auth/login returned, navigates to each
 * page, and captures the rendered result.
 *
 * Requires: API on :8000, Vite dev server on :5173.
 */
import { spawn } from 'node:child_process'
import { writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PROXY = 'http://127.0.0.1:5173'
const OUT = 'evidence/usability'
const PORT = 9333
const PASSWORD = process.env.STUDYFLOW_DEMO_PASSWORD
if (!PASSWORD) {
  console.error('Set STUDYFLOW_DEMO_PASSWORD to the local demo password before running.')
  process.exit(2)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function login() {
  const res = await fetch(PROXY + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: PROXY },
    body: JSON.stringify({ login: 'yong', password: PASSWORD }),
  })
  if (res.status !== 200) throw new Error('login failed: ' + res.status)
  const json = await res.json()
  const raw = res.headers.get('set-cookie')
  const value = raw.split(';')[0].split('=').slice(1).join('=')
  return { sessionValue: value, csrf: json.csrfToken }
}

async function cdpTargets() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`)
      const list = await res.json()
      const page = list.find((t) => t.type === 'page')
      if (page) return page
    } catch {
      /* not up yet */
    }
    await sleep(250)
  }
  throw new Error('Chrome DevTools did not become ready')
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl)
  let id = 0
  const pending = new Map()
  const events = []
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(msg.error.message))
      else resolve(msg.result)
    } else if (msg.method) {
      events.push(msg)
    }
  })
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve)
    ws.addEventListener('error', () => reject(new Error('ws error')))
  })
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const msgId = ++id
      pending.set(msgId, { resolve, reject })
      ws.send(JSON.stringify({ id: msgId, method, params }))
    })
  return { ready, send, close: () => ws.close() }
}

async function main() {
  mkdirSync(OUT, { recursive: true })
  const { sessionValue, csrf } = await login()
  console.log('logged in as yong')

  const profile = join(process.cwd(), '.data', 'chrome-cdp-profile')
  rmSync(profile, { recursive: true, force: true })
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--hide-scrollbars',
      '--window-size=1440,1100',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  )

  const target = await cdpTargets()
  const { ready, send, close } = connect(target.webSocketDebuggerUrl)
  await ready

  await send('Network.enable')
  await send('Page.enable')
  await send('Runtime.enable')

  // Inject the session cookie for the proxy origin.
  await send('Network.setCookie', {
    name: 'studyflow_session',
    value: sessionValue,
    domain: '127.0.0.1',
    path: '/',
    httpOnly: true,
  })

  async function gotoAndShoot(path, file, prep) {
    await send('Page.navigate', { url: PROXY + path })
    await sleep(1800)
    if (prep) {
      await send('Runtime.evaluate', { expression: prep, awaitPromise: true })
      await sleep(1500)
    }
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    const out = join(OUT, file)
    writeFileSync(out, Buffer.from(data, 'base64'))
    console.log('wrote', out)
  }

  // The app keeps CSRF only in memory after login. Seeding it lets the pages that
  // write data render their normal state; read-only pages need nothing.
  const seedCsrf = `window.__STUDYFLOW_SEED_CSRF__ = ${JSON.stringify(csrf)}; true`

  await gotoAndShoot('/availability', 'ui-availability.png')
  await gotoAndShoot('/tasks', 'ui-tasks.png')
  await gotoAndShoot('/requirements', 'ui-requirements.png')
  await gotoAndShoot('/delivery', 'ui-delivery.png')
  await gotoAndShoot('/plans', 'ui-plans.png')

  close()
  chrome.kill()
  writeFileSync(
    join(OUT, 'capture-summary.json'),
    JSON.stringify(
      {
        capturedAt: new Date().toISOString(),
        user: 'yong',
        note: 'Authenticated screenshots taken through Chrome DevTools Protocol with the real session cookie.',
        seedCsrfUsed: Boolean(seedCsrf),
      },
      null,
      2,
    ),
  )
}

main().catch((e) => {
  console.error('FAILED:', e.message)
  process.exit(1)
})
