/**
 * Two-session regression for the availability P1 findings in PR #2 review.
 *
 * Real browser (session A, the user) + a second API session (session B, another
 * tab/device) against the real backend. Checks:
 *
 *  1. Single-day edit: A's unsaved input is based on an old version. B saves
 *     "explicitly no time" for the same day first. After the page refreshes on
 *     focus, A must still hold its input, show that data changed, and must not
 *     be able to overwrite B until A explicitly reviews the new data.
 *  2. "Fill this week" preview: after a 409 the old preview must be gone (it
 *     cannot be re-submitted), chosen slots must stay, and only a fresh preview
 *     may be confirmed with the new version.
 *  3. "Reuse last week" preview: same conflict rule.
 *  6/7. Cross-week review fix: after switching week both preview panels must
 *     immediately lose their confirm buttons (even if the old preview response
 *     arrives late), no PUT may be sent before a new preview, and the next PUT
 *     must target only the displayed week.
 *
 * Requires: backend on :8000, Vite on :5173, local Chrome, and
 * STUDYFLOW_TEST_PASSWORD set to the password of the account under test.
 */
import { spawn, execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9510
const APP = 'http://127.0.0.1:5173'
const API = 'http://127.0.0.1:8000'
const LOGIN = process.env.STUDYFLOW_TEST_LOGIN ?? 'exp06'
const PASSWORD = process.env.STUDYFLOW_TEST_PASSWORD
const PY = '.data/runtime/python312/python.exe'
if (!PASSWORD) {
  console.error('Set STUDYFLOW_TEST_PASSWORD for the account under test')
  process.exit(2)
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0
let fail = 0
function check(name, ok, detail) {
  if (ok) {
    pass++
    console.log(`  PASS  ${name}`)
  } else {
    fail++
    console.log(`  FAIL  ${name}${detail !== undefined ? ' -> ' + JSON.stringify(detail).slice(0, 300) : ''}`)
  }
}

// --- Shanghai calendar helpers (same convention as the page) ---
const OFFSET = 8 * 3600 * 1000
const pad = (n) => String(n).padStart(2, '0')
function dateKeyUtc(d) {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}
function shanghaiToday() {
  return dateKeyUtc(new Date(Date.now() + OFFSET))
}
function addDays(key, n) {
  const d = new Date(`${key}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return dateKeyUtc(d)
}
function mondayOf(key) {
  const d = new Date(`${key}T00:00:00Z`)
  return addDays(key, -((d.getUTCDay() + 6) % 7))
}
function inst(day, time) {
  return `${day}T${time}:00+08:00`
}

// The reset helper imports backend.app.db, which reads STUDYFLOW_DATABASE_URL
// at import time. If the shell has not sourced the local env file yet, read it
// for the child process (the API calls above do not need it).
function childEnv() {
  if (process.env.STUDYFLOW_DATABASE_URL) return process.env
  try {
    const text = readFileSync('.data/database-env.ps1', 'utf8')
    const extra = {}
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\$env:([A-Z_]+)='(.*)'\s*$/)
      if (m) extra[m[1]] = m[2]
    }
    return { ...process.env, ...extra }
  } catch {
    return process.env
  }
}

// --- Session B (plain API, same account) ---
let cookie = ''
let csrf = ''
async function apiLogin() {
  const res = await fetch(`${API}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: LOGIN, password: PASSWORD }),
  })
  if (res.status !== 200) throw new Error(`API login failed: ${res.status}`)
  cookie = res.headers.get('set-cookie').split(';')[0]
  csrf = (await res.json()).csrfToken
}
async function apiCall(method, path, body) {
  const headers = { Accept: 'application/json' }
  if (cookie) headers.Cookie = cookie
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (method !== 'GET') headers['X-CSRF-Token'] = csrf
  const res = await fetch(API + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, json: text ? JSON.parse(text) : null }
}
const getAvail = async () => (await apiCall('GET', '/api/me/availability')).json
const putAvail = (expectedVersion, startAt, endAt, windows) =>
  apiCall('PUT', '/api/me/availability', { expectedVersion, replaceRange: { startAt, endAt }, windows })

function windowsOn(avail, day) {
  const from = new Date(inst(day, '00:00')).getTime()
  const to = new Date(inst(addDays(day, 1), '00:00')).getTime()
  return (avail.windows ?? []).filter((w) => new Date(w.startAt).getTime() < to && new Date(w.endAt).getTime() > from)
}
function coveredOn(avail, day) {
  const from = new Date(inst(day, '00:00')).getTime()
  const to = new Date(inst(addDays(day, 1), '00:00')).getTime()
  return (avail.coverage ?? []).some((c) => new Date(c.startAt).getTime() <= from && new Date(c.endAt).getTime() >= to)
}

// --- Browser CDP plumbing ---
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
  const events = []
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data)
    if (m.id && pending.has(m.id)) {
      const { resolve: res, reject: rej } = pending.get(m.id)
      pending.delete(m.id)
      m.error ? rej(new Error(m.error.message)) : res(m.result)
    } else if (m.method) {
      events.push(m)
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
  return { ready, send, close: () => ws.close(), events }
}
const evalJs = async (cdp, expression) => {
  const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  return r.result.value
}
const pageText = (cdp) => evalJs(cdp, `document.body.innerText`)
async function clickByText(cdp, text, exact = true) {
  return evalJs(
    cdp,
    `(() => {
      const btns = [...document.querySelectorAll('button')];
      const b = btns.find(x => ${exact ? `x.textContent.trim() === ${JSON.stringify(text)}` : `x.textContent.includes(${JSON.stringify(text)})`});
      if (!b) return { clicked: false, buttons: btns.map(x => x.textContent.trim()).slice(0, 30) };
      if (b.disabled) return { clicked: false, disabled: true, text: b.textContent.trim() };
      b.click();
      return { clicked: true, text: b.textContent.trim() };
    })()`,
  )
}

/** Count PUT /api/me/availability requests (Network events) after `from`. */
function availabilityPutCount(cdp, from) {
  return cdp.events
    .slice(from)
    .filter(
      (e) =>
        e.method === 'Network.requestWillBeSent' &&
        e.params?.request?.method === 'PUT' &&
        e.params.request.url.includes('/api/me/availability'),
    ).length
}

/** The last PUT /api/me/availability whose request body was captured after `from`. */
function lastAvailabilityPut(cdp, from) {
  for (let i = cdp.events.length - 1; i >= from; i--) {
    const e = cdp.events[i]
    if (e.method !== 'Network.requestWillBeSent') continue
    const r = e.params?.request
    if (r?.method !== 'PUT' || !r.url.includes('/api/me/availability')) continue
    try {
      return r.postData ? JSON.parse(r.postData) : null
    } catch {
      return null
    }
  }
  return null
}

async function main() {
  const today = shanghaiToday()
  const weekStart = mondayOf(today)
  const day1 = weekStart
  const day2 = addDays(weekStart, 1)
  const day3 = addDays(weekStart, 2)
  console.log(`\n测试账号 ${LOGIN}，本周一开始 ${weekStart}，今天 ${today}\n`)

  // Clean account so coverage/windows are known.
  execFileSync(PY, ['-m', 'scripts.reset_experiment', '--yes', '--login', LOGIN], { stdio: 'pipe', env: childEnv() })
  await apiLogin()

  const profile = join(process.cwd(), '.data', 'chrome-avail-conflict-profile')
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

  // Browser login.
  await cdp.send('Page.navigate', { url: `${APP}/login` })
  await sleep(2500)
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
  await sleep(3000)
  console.log(`浏览器登录后路径: ${await evalJs(cdp, 'location.pathname')}`)
  await evalJs(cdp, `document.querySelector('nav a[href="/availability"]').click(); true`)
  await sleep(1200)
  const initial = await getAvail()
  console.log(`初始版本 v${initial.availabilityVersion}\n`)

  // ================= 1. Single-day edit must not overwrite =================
  console.log('== 1. 单日编辑：旧输入的版本保留，核对前不能覆盖 ==')
  const fill = await evalJs(
    cdp,
    `(() => {
      const set = (el, v) => {
        const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const dateSel = [...document.querySelectorAll('select')].find(s => s.options.length === 7 && /^\\d{4}-\\d{2}-\\d{2}$/.test(s.options[0]?.value || ''));
      if (!dateSel) return { ok: false };
      set(dateSel, ${JSON.stringify(day1)});
      const times = [...document.querySelectorAll('input[type=time]')];
      if (times.length < 2) return { ok: false, times: times.length };
      set(times[0], '18:00');
      set(times[1], '21:00');
      return { ok: true, date: dateSel.value, times: times.map(t => t.value) };
    })()`,
  )
  console.log(`  A 已输入（未保存）: ${JSON.stringify(fill)}`)
  await sleep(400)

  // B saves "explicitly no time" for the same day -> version moves on.
  const b1 = await getAvail()
  const saveB1 = await putAvail(b1.availabilityVersion, inst(day1, '00:00'), inst(addDays(day1, 1), '00:00'), [])
  check('B 保存「明确无空」成功', saveB1.status === 200, saveB1.json)
  const afterB1 = await getAvail()
  check(
    'B 的「明确无空」已落库',
    coveredOn(afterB1, day1) && windowsOn(afterB1, day1).length === 0,
    { windows: windowsOn(afterB1, day1) },
  )

  // Focus refresh: A must keep its input and warn.
  await evalJs(cdp, `window.dispatchEvent(new Event('focus')); true`)
  await sleep(1800)
  const t1 = await pageText(cdp)
  check('A 切回后提示数据已在其他会话更新', t1.includes('可用时间已在其他会话更新'))
  const saveState = await evalJs(
    cdp,
    `(() => {
      const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '保存这一天' || x.textContent.trim() === '请先核对最新数据');
      return b ? { text: b.textContent.trim(), disabled: b.disabled } : null;
    })()`,
  )
  check('核对前 A 的保存按钮被禁用', saveState && saveState.disabled === true, saveState)
  const row1 = await evalJs(cdp, `(() => { const column=[...document.querySelectorAll('[data-date]')].find(el=>el.dataset.date===${JSON.stringify(day1)}); return column?.innerText ?? '' })()`)
  check('A 看到该日已是最新状态（明确无空）', row1.includes('明确无空'), row1)
  const stillB1 = await getAvail()
  check('核对前 B 的「明确无空」未被覆盖', windowsOn(stillB1, day1).length === 0, { windows: windowsOn(stillB1, day1) })

  // Explicit review, then save.
  const ack = await clickByText(cdp, '我已核对最新数据，允许提交')
  check('可以显式确认已核对最新数据', ack.clicked === true, ack)
  await sleep(400)
  const saveBtn = await clickByText(cdp, '保存这一天')
  check('核对后 A 可以提交', saveBtn.clicked === true, saveBtn)
  await sleep(2500)
  const afterA1 = await getAvail()
  const a1Windows = windowsOn(afterA1, day1)
  check(
    'A 核对并提交后写入自己的时段',
    a1Windows.length === 1 && new Date(a1Windows[0].startAt).toISOString().slice(11, 16) === '10:00' && new Date(a1Windows[0].endAt).toISOString().slice(11, 16) === '13:00',
    a1Windows,
  )

  // ================= 2. Fill-this-week preview invalidation =================
  console.log('\n== 2. 填写本周：409 后旧预览失效，重新预览后才能保存 ==')
  // Select two slots on day2.
  const selected = await evalJs(
    cdp,
    `(() => {
      const labels = [${JSON.stringify(`${day2} 9点`)}, ${JSON.stringify(`${day2} 10点`)}];
      const clicked = [];
      for (const l of labels) {
        const b = [...document.querySelectorAll('button')].find(x => x.getAttribute('aria-label') === l);
        if (!b) return { ok: false, missing: l };
        b.click(); clicked.push(l);
      }
      return { ok: true, clicked };
    })()`,
  )
  check('A 在格子表选中 day2 的两个时段', selected.ok === true, selected)
  await sleep(400)
  const p1 = await clickByText(cdp, '预览')
  check('A 点击预览', p1.clicked === true, p1)
  await sleep(1800)
  const confirm1 = await evalJs(
    cdp,
    `(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('确认并保存')); return b ? { text: b.textContent.trim(), disabled: b.disabled } : null })()`,
  )
  check('A 看到预览并出现确认按钮', confirm1 !== null, confirm1)
  const previewVersion1 = Number((confirm1?.text.match(/v(\d+)/) ?? [])[1])

  // B bumps the version by saving day3.
  const b2 = await getAvail()
  const saveB2 = await putAvail(b2.availabilityVersion, inst(day3, '00:00'), inst(addDays(day3, 1), '00:00'), [
    { startAt: inst(day3, '10:00'), endAt: inst(day3, '11:00') },
  ])
  check('B 保存 day3 的时段（版本前进）', saveB2.status === 200 && saveB2.json.availabilityVersion === previewVersion1 + 1, {
    status: saveB2.status,
    previewVersion1,
    now: saveB2.json?.availabilityVersion,
  })

  const clickConfirm1 = await clickByText(cdp, '确认并保存', false)
  check('A 点击旧预览的确认按钮', clickConfirm1.clicked === true, clickConfirm1)
  await sleep(2500)
  const t2 = await pageText(cdp)
  check('409 后提示需要重新预览', t2.includes('可用时间已在其他会话更新') && t2.includes('重新点「预览」'))
  const confirmGone = await evalJs(cdp, `![...document.querySelectorAll('button')].some(x=>x.textContent.includes('确认并保存'))`)
  check('旧预览已失效（确认按钮消失）', confirmGone === true)
  const selectedAfter = await evalJs(
    cdp,
    `(() => { const n=[...document.querySelectorAll('button[aria-pressed="true"]')].filter(b=>(b.getAttribute('aria-label')||'').startsWith(${JSON.stringify(day2 + ' ')})).length; return n })()`,
  )
  check('A 已选时段仍保留（2 个）', selectedAfter === 2, selectedAfter)
  const dbAfterConflict = await getAvail()
  check(
    'B 的 day3 修改未被旧预览覆盖，day2 未被写入',
    windowsOn(dbAfterConflict, day3).length === 1 && windowsOn(dbAfterConflict, day2).length === 0,
    { day2: windowsOn(dbAfterConflict, day2), day3: windowsOn(dbAfterConflict, day3) },
  )

  // Fresh preview then confirm with the new version.
  const p2 = await clickByText(cdp, '预览')
  check('A 重新点击预览', p2.clicked === true, p2)
  await sleep(1800)
  const confirm2 = await evalJs(
    cdp,
    `(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('确认并保存')); return b ? b.textContent.trim() : null })()`,
  )
  const previewVersion2 = Number((confirm2?.match(/v(\d+)/) ?? [])[1])
  check('新预览使用更新后的版本', Number.isInteger(previewVersion2) && previewVersion2 > previewVersion1, { previewVersion1, previewVersion2 })
  const clickConfirm2 = await clickByText(cdp, '确认并保存', false)
  check('A 确认新预览', clickConfirm2.clicked === true, clickConfirm2)
  await sleep(2500)
  const dbAfter2 = await getAvail()
  const d2 = windowsOn(dbAfter2, day2)
  check(
    '重新预览后按最新版本保存成功（day2 09:00-11:00）',
    d2.length === 1 && new Date(d2[0].startAt).toISOString().slice(11, 16) === '01:00' && new Date(d2[0].endAt).toISOString().slice(11, 16) === '03:00',
    d2,
  )

  // ================= 3. Reuse last week preview invalidation =================
  console.log('\n== 3. 复用上周：409 后旧预览失效，重新检查后才能保存 ==')
  // Move to the next week. The week just filled (now fully covered, with
  // windows on Mon-Thu) becomes "last week"; the next week is still empty, so
  // the copy has something real to write.
  const nav = await clickByText(cdp, '下一周 →')
  check('A 切到下一周', nav.clicked === true, nav)
  await sleep(1200)
  const nextWeekStart = addDays(weekStart, 7)
  const nextMonday = nextWeekStart
  const nextSunday = addDays(nextWeekStart, 6)

  // Reload so the reuse panel sees the full coverage created by the batch save.
  await evalJs(cdp, `window.dispatchEvent(new Event('focus')); true`)
  await sleep(1800)
  const reuseBtn = await evalJs(
    cdp,
    `(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='检查上周并预览'); return b ? { disabled: b.disabled } : null })()`,
  )
  check('A 的「检查上周并预览」可用', reuseBtn !== null && reuseBtn.disabled === false, reuseBtn)
  const rp1 = await clickByText(cdp, '检查上周并预览')
  check('A 点击检查上周并预览', rp1.clicked === true, rp1)
  await sleep(1800)
  const reuseConfirm1 = await evalJs(
    cdp,
    `(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('确认复用')); return b ? { text: b.textContent.trim(), disabled: b.disabled } : null })()`,
  )
  check('A 看到复用预览', reuseConfirm1 !== null, reuseConfirm1)

  // B bumps the version by saving next week's Sunday (outside the copied days).
  const b4 = await getAvail()
  const saveB4 = await putAvail(b4.availabilityVersion, inst(nextSunday, '00:00'), inst(addDays(nextSunday, 1), '00:00'), [
    { startAt: inst(nextSunday, '10:00'), endAt: inst(nextSunday, '11:00') },
  ])
  check('B 保存下周日的时段（版本前进）', saveB4.status === 200, saveB4.json)

  const clickReuseConfirm = await clickByText(cdp, '确认复用', false)
  check('A 点击旧复用预览的确认按钮', clickReuseConfirm.clicked === true, clickReuseConfirm)
  await sleep(2500)
  const t3 = await pageText(cdp)
  check('409 后提示需要重新检查上周', t3.includes('可用时间已在其他会话更新') && t3.includes('检查上周并预览'))
  const reuseConfirmGone = await evalJs(cdp, `![...document.querySelectorAll('button')].some(x=>x.textContent.includes('确认复用'))`)
  check('旧复用预览已失效（确认按钮消失）', reuseConfirmGone === true)
  const dbAfterReuseConflict = await getAvail()
  check(
    'B 的下周日修改未被旧复用预览覆盖，下周一尚未被复制',
    windowsOn(dbAfterReuseConflict, nextSunday).length === 1 && windowsOn(dbAfterReuseConflict, nextMonday).length === 0,
    { nextSunday: windowsOn(dbAfterReuseConflict, nextSunday), nextMonday: windowsOn(dbAfterReuseConflict, nextMonday) },
  )

  const rp2 = await clickByText(cdp, '检查上周并预览')
  check('A 重新检查上周', rp2.clicked === true, rp2)
  await sleep(1800)
  const clickReuseConfirm2 = await clickByText(cdp, '确认复用', false)
  check('A 确认新的复用预览', clickReuseConfirm2.clicked === true, clickReuseConfirm2)
  await sleep(2500)
  const dbAfterReuse = await getAvail()
  const nextMondayWindows = windowsOn(dbAfterReuse, nextMonday)
  check(
    '重新检查后按最新版本复用成功（下周一 18:00-21:00），B 的下周日修改保留',
    nextMondayWindows.length === 1 && windowsOn(dbAfterReuse, nextSunday).length === 1,
    { nextMonday: nextMondayWindows, nextSunday: windowsOn(dbAfterReuse, nextSunday) },
  )

  // ================= 4. Cross-week single-day save follows displayed week ====
  console.log('\n== 4. 跨周保存：单日日期跟随当前周，不改到上一周 ==')
  const weekAfter = addDays(nextWeekStart, 7)
  const previousWeekFirst = nextWeekStart
  const beforeCross = await getAvail()
  const earlierWindows = (avail) =>
    (avail.windows ?? [])
      .filter((w) => new Date(w.startAt).getTime() < new Date(inst(weekAfter, '00:00')).getTime())
      .map((w) => `${w.startAt}/${w.endAt}`)
      .sort()
  const nav2 = await clickByText(cdp, '下一周 →')
  check('A 再点「下一周 →」', nav2.clicked === true, nav2)
  await sleep(500)

  const shownAfterNav = await evalJs(
    cdp,
    `(() => {
      const s = [...document.querySelectorAll('select')].find(x => x.options.length === 7 && /^\\d{4}-\\d{2}-\\d{2}$/.test(x.options[0]?.value || ''));
      const heading = document.querySelector('.week-nav strong')?.textContent || '';
      return { value: s ? s.value : null, firstOption: s ? s.options[0].value : null, heading };
    })()`,
  )
  check('切换周后单日日期下拉框显示新周第一天', shownAfterNav.value === weekAfter && shownAfterNav.firstOption === weekAfter, shownAfterNav)

  const ticked = await evalJs(
    cdp,
    `(() => {
      const l = [...document.querySelectorAll('label.checkbox')].find(x => x.textContent.includes('当天明确无空'));
      const cb = l && l.querySelector('input');
      if (!cb) return { ok: false };
      if (!cb.checked) cb.click();
      return { ok: true, checked: cb.checked };
    })()`,
  )
  check('不手动重选日期，直接勾选「当天明确无空」', ticked.ok === true && ticked.checked === true, ticked)
  const crossMark = cdp.events.length
  const saveCross = await clickByText(cdp, '保存这一天')
  check('A 点击保存这一天', saveCross.clicked === true, saveCross)
  await sleep(2500)
  const crossPut = lastAvailabilityPut(cdp, crossMark)
  check(
    'PUT 的 replaceRange 指向新周周一（不是上一周）',
    !!crossPut &&
      crossPut.replaceRange?.startAt === inst(weekAfter, '00:00') &&
      crossPut.replaceRange?.endAt === inst(addDays(weekAfter, 1), '00:00') &&
      Array.isArray(crossPut.windows) &&
      crossPut.windows.length === 0,
    crossPut,
  )
  const afterCross = await getAvail()
  check(
    '保存后新周周一成为「明确无空」，此前的周数据未改',
    coveredOn(afterCross, weekAfter) &&
      windowsOn(afterCross, weekAfter).length === 0 &&
      JSON.stringify(earlierWindows(afterCross)) === JSON.stringify(earlierWindows(beforeCross)),
    { weekAfter: windowsOn(afterCross, weekAfter), covered: coveredOn(afterCross, weekAfter), prevBefore: earlierWindows(beforeCross), prevAfter: earlierWindows(afterCross) },
  )
  const newWeekRow = await evalJs(
    cdp,
    `(() => { const column=[...document.querySelectorAll('[data-date]')].find(el=>el.dataset.date===${JSON.stringify(weekAfter)}); return column?.innerText ?? '' })()`,
  )
  check('保存后的周表该日显示「明确无空」', newWeekRow.includes('明确无空'), newWeekRow)

  // ================= 5. Offline focus refresh must keep edits ================
  console.log('\n== 5. 断网焦点刷新失败：保留周表与单日输入，恢复后可重试 ==')
  const gridDay = addDays(weekAfter, 1)
  const gridLabel = `${gridDay} 14点`
  const pick = await evalJs(
    cdp,
    `(() => {
      const b = [...document.querySelectorAll('button')].find(x => x.getAttribute('aria-label') === ${JSON.stringify(gridLabel)});
      if (!b) return { ok: false };
      if (b.getAttribute('aria-pressed') !== 'true') b.click();
      return { ok: true };
    })()`,
  )
  await sleep(300)
  const picked = await evalJs(
    cdp,
    `(() => { const b = document.querySelector('button[aria-label=' + JSON.stringify(${JSON.stringify(gridLabel)}) + ']'); return b ? b.getAttribute('aria-pressed') : null })()`,
  )
  check('A 在周表选中一个时段', pick.ok === true && picked === 'true', { pick, picked })

  const offlineDay = addDays(weekAfter, 2)
  const dateSet = await evalJs(
    cdp,
    `(() => {
      const s = [...document.querySelectorAll('select')].find(x => x.options.length === 7 && /^\\d{4}-\\d{2}-\\d{2}$/.test(x.options[0]?.value || ''));
      if (!s) return null;
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(s, ${JSON.stringify(offlineDay)});
      s.dispatchEvent(new Event('input', { bubbles: true }));
      s.dispatchEvent(new Event('change', { bubbles: true }));
      return s.value;
    })()`,
  )
  check('A 把单日日期选到本周另一天', dateSet === offlineDay, dateSet)
  await sleep(300)
  // Checkbox was left checked by section 4: uncheck then check it again.
  await evalJs(cdp, `(() => { const cb=[...document.querySelectorAll('label.checkbox input')].find(x=>x.closest('label').textContent.includes('当天明确无空')); if (cb && cb.checked) cb.click(); return true })()`)
  await sleep(200)
  const reTicked = await evalJs(
    cdp,
    `(() => {
      const cb = [...document.querySelectorAll('label.checkbox input')].find(x => x.closest('label').textContent.includes('当天明确无空'));
      if (!cb) return null;
      if (!cb.checked) cb.click();
      return cb.checked;
    })()`,
  )
  check('A 重新勾选单日「当天明确无空」', reTicked === true, reTicked)
  await sleep(200)

  const beforeFailure = await getAvail()
  await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
  await evalJs(cdp, `window.dispatchEvent(new Event('focus')); true`)
  await sleep(1300)
  const offlineText = await pageText(cdp)
  check('断网后焦点刷新失败，显示失败提示', offlineText.includes('刷新失败'))
  const offlineState = await evalJs(
    cdp,
    `(() => {
      const cb = [...document.querySelectorAll('label.checkbox input')].find(x => x.closest('label').textContent.includes('当天明确无空'));
      const dateSel = [...document.querySelectorAll('select')].find(x => x.options.length === 7 && /^\\d{4}-\\d{2}-\\d{2}$/.test(x.options[0]?.value || ''));
      const grid = document.querySelector('button[aria-label=' + JSON.stringify(${JSON.stringify(gridLabel)}) + ']');
      const retry = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '重试刷新');
      return {
        hasHeading: document.body.innerText.includes('我的可用时间'),
        hasEditor: document.body.innerText.includes('只改单日') && Boolean(document.querySelector('.week-grid .slot')),
        checked: cb ? cb.checked : null,
        gridPressed: grid ? grid.getAttribute('aria-pressed') : null,
        dateValue: dateSel ? dateSel.value : null,
        retry: !!retry && !retry.disabled,
      };
    })()`,
  )
  check(
    '刷新失败时页面仍渲染编辑组件（不只剩错误提示）',
    offlineState.hasHeading && offlineState.hasEditor && offlineState.checked === true && offlineState.gridPressed === 'true',
    offlineState,
  )
  check('刷新失败时显示可用的重试入口', offlineState.retry === true, offlineState)
  check('刷新失败时单日日期保持用户所选', offlineState.dateValue === offlineDay, offlineState.dateValue)

  // Session B saves another day while A is offline: version advances.
  const bumpDay = addDays(weekAfter, 6)
  const b5 = await getAvail()
  const bump = await putAvail(b5.availabilityVersion, inst(bumpDay, '00:00'), inst(addDays(bumpDay, 1), '00:00'), [
    { startAt: inst(bumpDay, '08:00'), endAt: inst(bumpDay, '09:00') },
  ])
  check('A 断网期间 B 保存了另一天（版本前进）', bump.status === 200 && bump.json.availabilityVersion === beforeFailure.availabilityVersion + 1, bump.json)

  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  await sleep(500)
  const retry = await clickByText(cdp, '重试刷新')
  check('恢复网络后点击「重试刷新」成功发起', retry.clicked === true, retry)
  await sleep(2000)
  const afterRetryText = await pageText(cdp)
  check('重试成功后刷新失败提示消失', !afterRetryText.includes('刷新失败'))
  const afterRetry = await evalJs(
    cdp,
    `(() => {
      const cb = [...document.querySelectorAll('label.checkbox input')].find(x => x.closest('label').textContent.includes('当天明确无空'));
      const dateSel = [...document.querySelectorAll('select')].find(x => x.options.length === 7 && /^\\d{4}-\\d{2}-\\d{2}$/.test(x.options[0]?.value || ''));
      const grid = document.querySelector('button[aria-label=' + JSON.stringify(${JSON.stringify(gridLabel)}) + ']');
      const save = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '保存这一天' || x.textContent.trim() === '请先核对最新数据');
      return {
        checked: cb ? cb.checked : null,
        gridPressed: grid ? grid.getAttribute('aria-pressed') : null,
        dateValue: dateSel ? dateSel.value : null,
        saveText: save ? save.textContent.trim() : null,
        saveDisabled: save ? save.disabled : null,
        warning: document.body.innerText.includes('可用时间已在其他会话更新'),
      };
    })()`,
  )
  check(
    '重试成功且版本变化：输入/选格保留，提示核对，保存按钮禁用',
    afterRetry.checked === true &&
      afterRetry.gridPressed === 'true' &&
      afterRetry.dateValue === offlineDay &&
      afterRetry.warning === true &&
      afterRetry.saveDisabled === true &&
      afterRetry.saveText === '请先核对最新数据',
    afterRetry,
  )

  const ack2 = await clickByText(cdp, '我已核对最新数据，允许提交')
  check('A 核对最新数据后可继续提交', ack2.clicked === true, ack2)
  await sleep(400)
  const offlineMark = cdp.events.length
  const save2 = await clickByText(cdp, '保存这一天')
  check('A 核对后点击保存这一天', save2.clicked === true, save2)
  await sleep(2500)
  const offlinePut = lastAvailabilityPut(cdp, offlineMark)
  check(
    '核对后实际提交的日期与下拉框显示一致（offlineDay）',
    !!offlinePut && offlinePut.replaceRange?.startAt === inst(offlineDay, '00:00') && offlinePut.replaceRange?.endAt === inst(addDays(offlineDay, 1), '00:00'),
    offlinePut?.replaceRange,
  )
  const finalAvail = await getAvail()
  check(
    '保存后的数据：offlineDay 明确无空，B 的 bumpDay 修改与其它数据仍在',
    coveredOn(finalAvail, offlineDay) &&
      windowsOn(finalAvail, offlineDay).length === 0 &&
      windowsOn(finalAvail, bumpDay).length === 1 &&
      windowsOn(finalAvail, gridDay).length === 0,
    { offlineDay: windowsOn(finalAvail, offlineDay), bumpDay: windowsOn(finalAvail, bumpDay), gridDay: windowsOn(finalAvail, gridDay) },
  )

  // ============ 6. Week editor: preview belongs to its displayed week =========
  console.log('\n== 6. 填写本周跨周：旧预览失效，迟到响应不能恢复，重新预览只提交当前周 ==')
  await evalJs(
    cdp,
    `(() => {
      if (!window.__origFetchForPreview) {
        window.__origFetchForPreview = window.fetch;
        window.fetch = async (...args) => {
          const res = await window.__origFetchForPreview(...args);
          if (window.__holdNextPreview && String(args[0]).includes('/api/me/availability/preview')) {
            window.__holdNextPreview = false;
            await new Promise((resolve) => { window.__releaseHeldPreview = resolve; });
          }
          return res;
        };
      }
      window.__holdNextPreview = true;
      window.__releaseHeldPreview = null;
      return true;
    })()`,
  )
  const editWeekOld = weekAfter
  const editWeekNew = addDays(weekAfter, 7)
  const pickOldSlot = await evalJs(
    cdp,
    `(() => {
      const b = [...document.querySelectorAll('button')].find(x => x.getAttribute('aria-label') === ${JSON.stringify(`${editWeekOld} 8点`)});
      if (!b) return false;
      if (b.getAttribute('aria-pressed') !== 'true') b.click();
      return true;
    })()`,
  )
  check('A 在周填写面板选中本周周一 08:00–09:00 的格子', pickOldSlot === true)
  await sleep(300)
  const previewClick6 = await clickByText(cdp, '预览')
  check('A 点击预览（这次响应被故意扣住）', previewClick6.clicked === true, previewClick6)
  await sleep(800)
  let held6 = false
  for (let i = 0; i < 20; i++) {
    held6 = await evalJs(cdp, `typeof window.__releaseHeldPreview === 'function'`)
    if (held6) break
    await sleep(200)
  }
  check('预览请求已在途（响应被扣住）', held6 === true)
  const switchMark6 = cdp.events.length
  const nav6 = await clickByText(cdp, '下一周 →')
  check('在预览未返回时切到下一周', nav6.clicked === true, nav6)
  await sleep(500)
  const afterSwitch6 = await evalJs(
    cdp,
    `(() => {
      const c = [...document.querySelectorAll('button')].find(x => x.textContent.includes('确认并保存'));
      const p = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '预览' || x.textContent.trim() === '处理中…');
      return { confirm: !!c, previewDisabled: p ? p.disabled : null };
    })()`,
  )
  check('切周后旧预览立即失效（确认按钮消失）', afterSwitch6.confirm === false, afterSwitch6)
  check('切周后预览按钮不被旧请求卡住', afterSwitch6.previewDisabled === false, afterSwitch6)
  check('切周后、重新预览前没有发 PUT', availabilityPutCount(cdp, switchMark6) === 0, availabilityPutCount(cdp, switchMark6))

  const pickNewSlot = await evalJs(
    cdp,
    `(() => {
      const b = [...document.querySelectorAll('button')].find(x => x.getAttribute('aria-label') === ${JSON.stringify(`${editWeekNew} 8点`)});
      if (!b) return false;
      if (b.getAttribute('aria-pressed') !== 'true') b.click();
      return true;
    })()`,
  )
  check('A 在新周选中周一 08:00–09:00 的格子', pickNewSlot === true)
  await sleep(300)
  const previewClick6b = await clickByText(cdp, '预览')
  check('A 在新周重新点击预览', previewClick6b.clicked === true, previewClick6b)
  await sleep(1500)
  const rangeLead6 = `将确认范围 ${editWeekNew} 00:00`
  let textBeforeRelease = await evalJs(cdp, `document.body.innerText`)
  check('新周预览显示的是新周的确认范围', textBeforeRelease.includes(rangeLead6), textBeforeRelease.slice(0, 200))
  check('新周预览出现确认按钮', textBeforeRelease.includes('确认并保存'))

  // Release the old preview response (it arrives after the new preview is shown).
  await evalJs(cdp, `(() => { const f = window.__releaseHeldPreview; if (f) f(); window.__releaseHeldPreview = null; return true })()`)
  await sleep(800)
  const textAfterRelease = await evalJs(cdp, `document.body.innerText`)
  check('迟到的旧预览响应不能恢复旧按钮 / 不能替换新预览', textAfterRelease.includes(rangeLead6) && textAfterRelease.includes('确认并保存'), textAfterRelease.slice(0, 200))
  const putMark6 = cdp.events.length
  const confirm6 = await clickByText(cdp, '确认并保存', false)
  check('A 确认新周预览', confirm6.clicked === true, confirm6)
  await sleep(2500)
  const put6 = lastAvailabilityPut(cdp, putMark6)
  check(
    '周填写重新预览后 PUT 只提交当前显示的周',
    !!put6 &&
      put6.replaceRange?.startAt === inst(editWeekNew, '00:00') &&
      put6.replaceRange?.endAt === inst(addDays(editWeekNew, 7), '00:00') &&
      Array.isArray(put6.windows) &&
      put6.windows.every((w) => w.startAt.startsWith(editWeekNew)),
    put6,
  )

  // ============ 7. Reuse-week panel: preview belongs to its displayed week ====
  console.log('\n== 7. 复用上周跨周：旧预览失效，迟到响应不能恢复，重新检查只提交当前周 ==')
  // The previous week must be fully covered so the reuse button is enabled
  // for editWeekNew. B fills that week; A then re-reads availability on focus.
  const bCover = await getAvail()
  const coverResp = await putAvail(
    bCover.availabilityVersion,
    inst(editWeekOld, '00:00'),
    inst(addDays(editWeekOld, 7), '00:00'),
    [],
  )
  check('B 把 editWeekOld 这一周补成完整覆盖', coverResp.status === 200, coverResp.json)
  await evalJs(cdp, `window.dispatchEvent(new Event('focus')); true`)
  await sleep(1800)
  const reuseReady = await evalJs(
    cdp,
    `(() => {
      const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '检查上周并预览' || x.textContent.trim() === '检查中…');
      return b ? { text: b.textContent.trim(), disabled: b.disabled } : null;
    })()`,
  )
  check('A 的「检查上周并预览」在 editWeekNew 这周可用', reuseReady !== null && reuseReady.disabled === false, reuseReady)

  await evalJs(cdp, `window.__holdNextPreview = true; window.__releaseHeldPreview = null; true`)
  const reuseClick = await clickByText(cdp, '检查上周并预览')
  check('A 点击检查上周并预览（响应被故意扣住）', reuseClick.clicked === true, reuseClick)
  await sleep(800)
  let held7 = false
  for (let i = 0; i < 20; i++) {
    held7 = await evalJs(cdp, `typeof window.__releaseHeldPreview === 'function'`)
    if (held7) break
    await sleep(200)
  }
  check('复用预览请求已在途（响应被扣住）', held7 === true)
  const switchMark7 = cdp.events.length
  const nav7 = await clickByText(cdp, '下一周 →')
  check('在复用预览未返回时切到下一周', nav7.clicked === true, nav7)
  await sleep(500)
  const afterSwitch7 = await evalJs(
    cdp,
    `(() => {
      const c = [...document.querySelectorAll('button')].find(x => x.textContent.includes('确认复用'));
      const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '检查上周并预览' || x.textContent.trim() === '检查中…');
      return { confirm: !!c, checkDisabled: b ? b.disabled : null, checkText: b ? b.textContent.trim() : null };
    })()`,
  )
  check('切周后旧复用预览立即失效（确认复用按钮消失）', afterSwitch7.confirm === false, afterSwitch7)
  check('切周后「检查上周并预览」可用（不被旧请求卡住）', afterSwitch7.checkDisabled === false, afterSwitch7)
  check('切周后、重新检查前没有发 PUT', availabilityPutCount(cdp, switchMark7) === 0, availabilityPutCount(cdp, switchMark7))

  const editWeekNext = addDays(editWeekNew, 7)
  const reuseClick2 = await clickByText(cdp, '检查上周并预览')
  check('A 在新周重新点击检查上周并预览', reuseClick2.clicked === true, reuseClick2)
  await sleep(1500)
  const reuseRangeLead = editWeekNext
  let text7before = await evalJs(cdp, `document.body.innerText`)
  check('新周复用预览显示确认复用按钮', text7before.includes('确认复用'))
  const windowsTextBefore = await evalJs(cdp, `(() => { const el = document.querySelector('.window-list'); return el ? el.innerText : '' })()`)
  check('新周复用预览的时段落在新周', windowsTextBefore.includes(reuseRangeLead), windowsTextBefore)

  // Release the old reused preview response after the new preview is visible.
  await evalJs(cdp, `(() => { const f = window.__releaseHeldPreview; if (f) f(); window.__releaseHeldPreview = null; return true })()`)
  await sleep(800)
  const text7after = await evalJs(cdp, `document.body.innerText`)
  const windowsTextAfter = await evalJs(cdp, `(() => { const el = document.querySelector('.window-list'); return el ? el.innerText : '' })()`)
  check(
    '迟到的旧复用预览响应不能恢复旧按钮 / 不能替换新预览',
    text7after.includes('确认复用') && windowsTextAfter === windowsTextBefore,
    { before: windowsTextBefore.slice(0, 120), after: windowsTextAfter.slice(0, 120) },
  )
  const putMark7 = cdp.events.length
  const confirm7 = await clickByText(cdp, '确认复用', false)
  check('A 确认新周的复用预览', confirm7.clicked === true, confirm7)
  await sleep(2500)
  const put7 = lastAvailabilityPut(cdp, putMark7)
  check(
    '复用上周重新检查后 PUT 只提交当前显示的周',
    !!put7 &&
      put7.replaceRange?.startAt === inst(editWeekNext, '00:00') &&
      put7.replaceRange?.endAt === inst(addDays(editWeekNext, 7), '00:00') &&
      Array.isArray(put7.windows) &&
      put7.windows.length > 0 &&
      put7.windows.every((w) => w.startAt.startsWith(editWeekNext)),
    put7,
  )
  const final7 = await getAvail()
  check(
    '复用后的数据落在 editWeekNext，旧周无越界写入',
    windowsOn(final7, editWeekNext).length > 0 && windowsOn(final7, editWeekNext).every((w) => w.startAt.startsWith(editWeekNext)),
    windowsOn(final7, editWeekNext),
  )

  console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`)
  cdp.close()
  chrome.kill()
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('FAILED:', e.message)
  process.exit(2)
})
