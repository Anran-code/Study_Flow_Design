/**
 * Verify the P1-4 fix in a real browser: after a page reload the in-memory CSRF
 * token is gone, so the app must fall back to the login screen instead of
 * showing a logged-in UI whose writes would all fail.
 */
import { spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9455
const APP = 'http://127.0.0.1:5173'
const LOGIN = process.env.STUDYFLOW_TEST_LOGIN ?? 'exp01'
const PASSWORD = process.env.STUDYFLOW_DEMO_PASSWORD
if (!PASSWORD) {
  console.error('Set STUDYFLOW_DEMO_PASSWORD')
  process.exit(2)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page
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
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id)
      pending.delete(m.id)
      m.error ? reject(new Error(m.error.message)) : resolve(m.result)
    }
  })
  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', res)
    ws.addEventListener('error', () => rej(new Error('ws error')))
  })
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const mid = ++id
      pending.set(mid, { resolve: res, reject: rej })
      ws.send(JSON.stringify({ id: mid, method, params }))
    })
  return { ready, send, close: () => ws.close() }
}

const evalJs = async (cdp, expression) => {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  return r.result.value
}

async function main() {
  const profile = join(process.cwd(), '.data', 'chrome-p14-profile')
  rmSync(profile, { recursive: true, force: true })
  const chrome = spawn(
    CHROME,
    ['--headless=new', '--disable-gpu', '--no-sandbox', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, 'about:blank'],
    { stdio: 'ignore' },
  )

  const target = await waitTarget()
  const cdp = connect(target.webSocketDebuggerUrl)
  await cdp.ready
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Network.enable')

  console.log('\n=== P1-4 刷新后会话降级验证 ===\n')

  // 1. Log in through the UI.
  await cdp.send('Page.navigate', { url: `${APP}/login` })
  await sleep(2500)
  await evalJs(
    cdp,
    `(() => {
      const i = [...document.querySelectorAll('input')];
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
      set.call(i[0], ${JSON.stringify(LOGIN)}); i[0].dispatchEvent(new Event('input',{bubbles:true}));
      set.call(i[1], ${JSON.stringify(PASSWORD)}); i[1].dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('form').requestSubmit();
      return true;
    })()`,
  )
  await sleep(3000)
  const afterLogin = await evalJs(cdp, `location.pathname`)
  console.log(`  登录后路径: ${afterLogin}`)
  const loggedIn = afterLogin === '/availability'
  console.log(`  ${loggedIn ? 'PASS' : 'FAIL'}  登录成功并进入主页面`)

  // 2. Reload the page. The CSRF token is in-memory only, so it is gone now,
  //    while the HttpOnly cookie is still valid.
  await cdp.send('Page.reload', { ignoreCache: false })
  await sleep(3500)
  const afterReload = await evalJs(cdp, `location.pathname`)
  const bodyText = await evalJs(cdp, `document.body.innerText.slice(0,120)`)
  console.log(`  刷新后路径: ${afterReload}`)
  console.log(`  刷新后页面: ${JSON.stringify(bodyText.replace(/\\n/g, ' | '))}`)

  const backToLogin = afterReload === '/login'
  console.log(`  ${backToLogin ? 'PASS' : 'FAIL'}  刷新后降级到登录页（不再假装已登录）`)

  // 3. Confirm the cookie is still there, proving the downgrade was deliberate.
  const cookies = await cdp.send('Network.getCookies', { urls: [APP] })
  const hasSession = cookies.cookies.some((c) => c.name === 'studyflow_session')
  console.log(`  ${hasSession ? 'INFO' : 'INFO'}  Cookie 仍存在: ${hasSession}（说明降级是前端主动选择）`)

  const ok = loggedIn && backToLogin
  console.log(`\n结论: ${ok ? 'P1-4 修复生效' : 'P1-4 未达预期'}\n`)
  cdp.close()
  chrome.kill()
  process.exit(ok ? 0 : 1)
}

main().catch((e) => {
  console.error('FAILED:', e.message)
  process.exit(2)
})
