/**
 * Browser-flow simulation through the Vite proxy (same path the React app uses).
 * Verifies the full user journey works end to end against real data.
 */
const PROXY = 'http://127.0.0.1:5173'
let cookie = ''
let csrf = ''

async function call(method, path, body) {
  const h = { Accept: 'application/json', Origin: PROXY }
  if (cookie) h.Cookie = cookie
  if (body !== undefined) h['Content-Type'] = 'application/json'
  if (method !== 'GET' && csrf) h['X-CSRF-Token'] = csrf
  const res = await fetch(PROXY + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await res.text()
  return { status: res.status, json: text ? JSON.parse(text) : null, setCookie: res.headers.get('set-cookie') }
}

let pass = 0
let fail = 0
function check(name, cond, detail) {
  if (cond) {
    pass++
    console.log(`  PASS  ${name}`)
  } else {
    fail++
    console.log(`  FAIL  ${name} ${detail ? JSON.stringify(detail).slice(0, 300) : ''}`)
  }
}

async function main() {
  console.log('\n=== 用户完整流程（经 Vite 同源代理） ===\n')

  console.log('1) 登录')
  const password = process.env.STUDYFLOW_DEMO_PASSWORD
  if (!password) {
    console.error('Set STUDYFLOW_DEMO_PASSWORD to the local demo password before running.')
    process.exit(2)
  }
  const login = await call('POST', '/api/auth/login', { login: 'yong', password })
  check('登录成功', login.status === 200, login.json)
  cookie = login.setCookie.split(';')[0]
  csrf = login.json.csrfToken
  const me = await call('GET', '/api/me')
  check('读取当前身份与空间', me.json?.personId === 'yong' && me.json.memberships.length === 2, me.json)

  console.log('\n2) 我的可用时间')
  const avail = await call('GET', '/api/me/availability')
  check('读取可用时间版本', typeof avail.json?.availabilityVersion === 'number', avail.json)
  const ver = avail.json.availabilityVersion

  // Pick a day that is NOT already covered, so the write is a real change.
  // Re-running this script on the same day must not depend on prior state.
  const covered = (avail.json.coverage ?? []).map((c) => c.startAt.slice(0, 10))
  let day = null
  for (let i = 3; i < 40; i++) {
    const candidate = new Date(Date.now() + i * 864e5).toISOString().slice(0, 10)
    if (!covered.includes(candidate)) {
      day = candidate
      break
    }
  }
  if (!day) throw new Error('找不到未覆盖的日期用于测试')
  console.log(`  使用未覆盖日期: ${day}`)

  const preview = await call('POST', '/api/me/availability/preview', {
    mode: 'REPEAT',
    sourceRange: { startAt: `${day}T00:00:00+08:00`, endAt: `${day}T00:00:00+08:00`.replace(/T.*/, 'T00:00:00+08:00') },
    targetRange: { startAt: `${day}T00:00:00+08:00`, endAt: `${day}T00:00:00+08:00` },
    windows: [],
  })
  // The 7-day source rule means this is expected to be rejected; that is the guard working.
  check('非法预览范围被拒绝', preview.status === 422, preview.json)

  const put = await call('PUT', '/api/me/availability', {
    expectedVersion: ver,
    replaceRange: { startAt: `${day}T00:00:00+08:00`, endAt: `${day}T23:59:00+08:00` },
    windows: [{ startAt: `${day}T19:00:00+08:00`, endAt: `${day}T21:00:00+08:00` }],
  })
  check('保存单日可用时间', put.status === 200 && put.json.changed === true, put.json)

  // The version returned by the successful write is now stale by definition.
  const stale = await call('PUT', '/api/me/availability', {
    expectedVersion: ver,
    replaceRange: { startAt: `${day}T00:00:00+08:00`, endAt: `${day}T23:59:00+08:00` },
    windows: [],
  })
  check('旧版本号写入被拒绝（乐观锁）', stale.status === 409, stale.json)

  console.log('\n3) 作业要求')
  const req = await call('POST', '/api/workspaces/group-a/assignments/group-a-assignment/requirements', {
    text: '浏览器流程验证用要求',
    source: 'USER_SUPPLEMENT',
  })
  check('新增要求', req.status === 201, req.json)
  const reqList = await call('GET', '/api/workspaces/group-a/assignments/group-a-assignment/requirements')
  check('要求可重新读取', reqList.json.requirements.some((r) => r.id === req.json.id), reqList.json)

  console.log('\n4) 任务与依赖')
  const t1 = await call('POST', '/api/workspaces/group-a/assignments/group-a-assignment/tasks', {
    title: '浏览器流程任务',
    personId: 'li',
    durationSeconds: 3600,
    deadline: `${day}T23:00:00+08:00`,
    requirementIds: [req.json.id],
  })
  check('新增任务', t1.status === 201, t1.json)
  const cycle = await call('PATCH', `/api/workspaces/group-a/assignments/group-a-assignment/tasks/${t1.json.id}`, {
    predecessors: [t1.json.id],
  })
  check('自依赖被拒绝', cycle.status === 422, cycle.json)

  console.log('\n5) 交付完整性')
  const cov = await call('GET', '/api/workspaces/group-a/assignments/group-a-assignment/coverage')
  const mine = cov.json.requirements.find((r) => r.requirementId === req.json.id)
  check('新要求显示缺少证据', mine?.status === 'MISSING', mine)

  console.log('\n6) 正式计划')
  const plans = await call('GET', '/api/workspaces/group-a/assignments/group-a-assignment/plans')
  check('计划历史可读取', plans.status === 200, plans.json)

  console.log(`\n结果：${pass} 通过 / ${fail} 失败\n`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('ABORTED:', e.message)
  process.exit(2)
})
