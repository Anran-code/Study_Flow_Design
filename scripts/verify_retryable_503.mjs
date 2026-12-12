/**
 * P2-2: prove a 503 is treated as an unsettled outcome, in a real browser.
 *
 * Method: a fault-injecting HTTP proxy sits between Chrome and the app. For the
 * FIRST plan-confirmation POST it lets the real backend commit, then answers
 * the browser with 503 CONFIRMATION_RETRYABLE. That is exactly the
 * "committed but the client saw an error" case the review asked about.
 *
 * The proxy only rewrites that one response; every other request, including the
 * Vite HMR websocket, is passed through untouched.
 */
import { spawn } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import { connect as netConnect } from 'node:net'
import { rmSync } from 'node:fs'
import { join } from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9488
const UPSTREAM_HOST = '127.0.0.1'
const UPSTREAM_PORT = 5173
const PASSWORD = process.env.STUDYFLOW_DEMO_PASSWORD
if (!PASSWORD) {
  console.error('Set STUDYFLOW_DEMO_PASSWORD')
  process.exit(2)
}
const LOGIN = process.env.STUDYFLOW_TEST_LOGIN ?? 'yong'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
let fail = 0
const check = (name, ok, detail) => {
  if (ok) {
    pass++
    console.log(`  PASS  ${name}`)
  } else {
    fail++
    console.log(`  FAIL  ${name}${detail ? ' -> ' + String(detail).slice(0, 200) : ''}`)
  }
}

/** Reverse proxy to Vite; injects one 503 on the first confirmation POST. */
function startFaultProxy() {
  let armed = true
  const server = createServer((req, res) => {
    const isConfirm = req.method === 'POST' && req.url.includes('/plan-confirmations')
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      const headers = { ...req.headers, host: `${UPSTREAM_HOST}:${UPSTREAM_PORT}` }
      delete headers['content-length']
      for (const h of ['connection', 'upgrade', 'keep-alive', 'transfer-encoding', 'expect']) delete headers[h]
      if (body.length) headers['content-length'] = String(body.length)

      const upstream = httpRequest(
        { host: UPSTREAM_HOST, port: UPSTREAM_PORT, path: req.url, method: req.method, headers },
        (up) => {
          const out = []
          up.on('data', (c) => out.push(c))
          up.on('end', () => {
            const payload = Buffer.concat(out)
            if (isConfirm && armed) {
              armed = false
              console.log(`  [proxy] 已转发确认请求（后端 ${up.statusCode}），向页面返回 503`)
              res.writeHead(503, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ error: { code: 'CONFIRMATION_RETRYABLE' }, requestId: 'synthetic' }))
              return
            }
            const outHeaders = { ...up.headers }
            delete outHeaders['transfer-encoding']
            delete outHeaders['content-length']
            res.writeHead(up.statusCode ?? 500, outHeaders)
            res.end(payload)
          })
        },
      )
      upstream.on('error', (e) => {
        res.writeHead(502)
        res.end(String(e.message))
      })
      if (body.length) upstream.write(body)
      upstream.end()
    })
  })

  // Pass HMR websocket upgrades straight through.
  server.on('upgrade', (req, socket, head) => {
    const conn = netConnect(UPSTREAM_PORT, UPSTREAM_HOST, () => {
      const headLine = [
        `${req.method} ${req.url} HTTP/1.1`,
        ...Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`),
        '',
        '',
      ].join('\r\n')
      conn.write(headLine)
      if (head && head.length) conn.write(head)
      socket.pipe(conn).pipe(socket)
    })
    conn.on('error', () => socket.destroy())
  })

  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })),
  )
}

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
      const { resolve: res, reject: rej } = pending.get(m.id)
      pending.delete(m.id)
      m.error ? rej(new Error(m.error.message)) : res(m.result)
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
  console.log('\n=== P2-2: 503 按结果待核实处理 ===\n')

  const { server, port } = await startFaultProxy()
  const APP = `http://127.0.0.1:${port}`
  console.log(`  代理: ${APP} -> ${UPSTREAM_HOST}:${UPSTREAM_PORT}`)

  const profile = join(process.cwd(), '.data', 'chrome-p22c-profile')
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

  await cdp.send('Page.navigate', { url: `${APP}/login` })
  await sleep(3000)
  await evalJs(
    cdp,
    `(() => {
      const i = [...document.querySelectorAll('input')];
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
      set.call(i[0], ${JSON.stringify(LOGIN)}); i[0].dispatchEvent(new Event('input',{bubbles:true}));
      set.call(i[1], ${JSON.stringify(PASSWORD)}); i[1].dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('form').requestSubmit(); return true;
    })()`,
  )
  await sleep(3500)

  const path = await evalJs(cdp, `location.pathname`)
  console.log(`  登录后路径: ${path}`)

  // Navigate IN-APP (client-side routing). A full page reload would drop the
  // in-memory CSRF token and the app would correctly fall back to /login
  // (that is the P1-4 behaviour), which would hide what this test measures.
  await evalJs(
    cdp,
    `(() => {
      const link = [...document.querySelectorAll('a')].find(a => a.textContent.includes('排程与计划确认'));
      if (!link) return 'no-link';
      link.click(); return 'clicked';
    })()`,
  )
  await sleep(3000)
  const planPath = await evalJs(cdp, `location.pathname`)
  console.log(`  计划页路径: ${planPath}`)
  const clicked = await evalJs(
    cdp,
    `(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '确认' && !b.disabled);
      if (!btn) return 'no-button';
      btn.click(); return 'clicked';
    })()`,
  )
  console.log(`  点击确认: ${clicked}`)
  await sleep(4000)

  const text1 = await evalJs(cdp, `document.body.innerText`)
  check('提示为「结果待核实」', /结果待核实/.test(text1), text1.slice(0, 200))
  check('不再断言「本次没有生效」', !/本次没有生效/.test(text1))
  check('提供「用原请求核实」按钮', /用原请求核实/.test(text1))

  const replay = await evalJs(
    cdp,
    `(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('用原请求核实'));
      if (!btn) return 'no-replay';
      btn.click(); return 'clicked';
    })()`,
  )
  console.log(`  点击核实: ${replay}`)
  await sleep(4500)

  const text2 = await evalJs(cdp, `document.body.innerText`)
  const m = text2.match(/已确认：正式版本 v(\d+)/)
  check('重放原键拿回原回执', Boolean(m), text2.slice(0, 300))

  console.log(`结果：${pass} 通过 / ${fail} 失败\n`)
  cdp.close()
  chrome.kill()
  server.close()
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('FAILED:', e.message)
  process.exit(2)
})
