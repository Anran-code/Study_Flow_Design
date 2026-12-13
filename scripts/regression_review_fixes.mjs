/**
 * Regression checks for the six issues raised in the PR review.
 *
 * Each check asserts the FIXED behaviour. Run against a live API:
 *   $env:STUDYFLOW_DEMO_PASSWORD='...'; node scripts/regression_review_fixes.mjs
 */
const BASE = 'http://127.0.0.1:8000'
const PW = process.env.STUDYFLOW_DEMO_PASSWORD
if (!PW) {
  console.error('Set STUDYFLOW_DEMO_PASSWORD')
  process.exit(2)
}

let pass = 0
let fail = 0
function check(id, desc, ok, detail) {
  if (ok) {
    pass++
    console.log(`  PASS  [${id}] ${desc}`)
  } else {
    fail++
    console.log(`  FAIL  [${id}] ${desc}${detail ? ' -> ' + JSON.stringify(detail).slice(0, 400) : ''}`)
  }
}

function session() {
  let cookie = ''
  let csrf = ''
  const call = async (method, path, body, extraHeaders = {}) => {
    const h = { Accept: 'application/json', ...extraHeaders }
    if (cookie) h.Cookie = cookie
    if (body !== undefined) h['Content-Type'] = 'application/json'
    if (method !== 'GET' && csrf && h['X-CSRF-Token'] === undefined) h['X-CSRF-Token'] = csrf
    const res = await fetch(BASE + path, {
      method,
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    return { status: res.status, json: text ? JSON.parse(text) : null, setCookie: res.headers.get('set-cookie') }
  }
  const login = async (name) => {
    cookie = ''
    csrf = ''
    const r = await call('POST', '/api/auth/login', { login: name, password: PW })
    if (r.status !== 200) throw new Error(`login ${name}: ${r.status} ${JSON.stringify(r.json)}`)
    cookie = r.setCookie.split(';')[0]
    csrf = r.json.csrfToken
    return r.json
  }
  return { call, login, get cookie() { return cookie }, get csrf() { return csrf } }
}

const WS = 'group-a'
const AS = 'group-a-assignment'
const FUTURE = () => new Date(Date.now() + 14 * 864e5).toISOString()

async function main() {
  console.log('\n=== PR 评审修复回归 ===\n')

  // ---------------------------------------------------------------- P1-2 --
  console.log('P1-2 普通成员只能修改本人任务')
  {
    const admin = session()
    await admin.login('yong')
    const created = await admin.call('POST', `/api/workspaces/${WS}/assignments/${AS}/tasks`, {
      title: `regr-li-${Date.now()}`,
      personId: 'li',
      durationSeconds: 3600,
      deadline: FUTURE(),
    })
    const tid = created.json.id

    const member = session()
    await member.login('dong') // MEMBER in group-a

    const patchOther = await member.call('PATCH', `/api/workspaces/${WS}/assignments/${AS}/tasks/${tid}`, {
      durationSeconds: 7200,
    })
    check('P1-2a', '普通成员修改他人任务工时被拒绝', patchOther.status === 403, patchOther.json)

    const after = await admin.call('GET', `/api/workspaces/${WS}/assignments/${AS}/tasks`)
    const row = after.json.tasks.find((t) => t.id === tid)
    check('P1-2b', '工时未被改动', row.durationSeconds === 3600, row.durationSeconds)

    const stateOther = await member.call('POST', `/api/workspaces/${WS}/assignments/${AS}/tasks/${tid}/state`, {
      state: 'IN_PROGRESS',
    })
    check('P1-2c', '普通成员推进他人任务状态被拒绝', stateOther.status === 403, stateOther.json)

    const blockOther = await member.call('POST', `/api/workspaces/${WS}/assignments/${AS}/tasks/${tid}/block`, {
      blocked: true,
      reason: 'test',
    })
    check('P1-2d', '普通成员标记他人任务阻塞被拒绝', blockOther.status === 403, blockOther.json)

    // A member CAN still edit their own task.
    const own = await admin.call('POST', `/api/workspaces/${WS}/assignments/${AS}/tasks`, {
      title: `regr-dong-${Date.now()}`,
      personId: 'dong',
      durationSeconds: 3600,
      deadline: FUTURE(),
    })
    const ownPatch = await member.call('PATCH', `/api/workspaces/${WS}/assignments/${AS}/tasks/${own.json.id}`, {
      durationSeconds: 5400,
    })
    check('P1-2e', '普通成员仍可修改本人任务', ownPatch.status === 200, ownPatch.json)

    await admin.call('DELETE', `/api/workspaces/${WS}/assignments/${AS}/tasks/${tid}`)
    await admin.call('DELETE', `/api/workspaces/${WS}/assignments/${AS}/tasks/${own.json.id}`)
  }

  // ---------------------------------------------------------------- P1-3 --
  console.log('\nP1-3 撤权后管理写入被拒绝（锁内复核角色）')
  {
    // Revoke yong's LEADER in group-b, then a manager-only write must fail.
    // (group-a keeps yong as LEADER so other checks still work.)
    const admin = session()
    await admin.login('dong') // LEADER of group-b
    const revoke = await admin.call('PUT', `/api/workspaces/group-b/members/yong/role`, { role: 'MEMBER' })
    check('P1-3a', '组长可撤销成员角色', revoke.status === 200, revoke.json)

    const yong = session()
    await yong.login('yong')
    const write = await yong.call('PATCH', `/api/workspaces/group-b/assignments/group-b-assignment`, {
      title: 'should be forbidden',
    })
    check('P1-3b', '撤权后管理写入返回 403', write.status === 403, write.json)

    // Restore.
    const restore = await admin.call('PUT', `/api/workspaces/group-b/members/yong/role`, { role: 'MEMBER' })
    check('P1-3c', '角色状态可恢复', restore.status === 200, restore.json)
  }

  // ---------------------------------------------------------------- P1-4 --
  console.log('\nP1-4 无 CSRF 时写请求被拒绝（前端据此要求重新登录）')
  {
    const s = session()
    await s.login('yong')
    const noToken = await fetch(BASE + '/api/auth/logout', { method: 'POST', headers: { Cookie: s.cookie } })
    check('P1-4a', '保留 Cookie 但不带 CSRF 的写请求被拒绝', noToken.status === 403, noToken.status)
    const me = await fetch(BASE + '/api/me', { headers: { Cookie: s.cookie } })
    check('P1-4b', '同样状态下 /api/me 仍返回 200（故前端必须主动降级为未登录）', me.status === 200, me.status)
    // Clean up: log out properly with the token.
    await s.call('POST', '/api/auth/logout')
  }

  // ---------------------------------------------------------------- P2-1 --
  console.log('\nP2-1 依赖环被拒绝（应用层）')
  {
    const s = session()
    await s.login('yong')
    const a = await s.call('POST', `/api/workspaces/${WS}/assignments/${AS}/tasks`, {
      title: `regr-cycA-${Date.now()}`,
      personId: 'li',
      durationSeconds: 3600,
      deadline: FUTURE(),
    })
    const b = await s.call('POST', `/api/workspaces/${WS}/assignments/${AS}/tasks`, {
      title: `regr-cycB-${Date.now()}`,
      personId: 'li',
      durationSeconds: 3600,
      deadline: FUTURE(),
      predecessors: [a.json.id],
    })
    check('P2-1a', '可建立单向依赖 B->A', b.status === 201, b.json)

    const close = await s.call('PATCH', `/api/workspaces/${WS}/assignments/${AS}/tasks/${a.json.id}`, {
      predecessors: [b.json.id],
    })
    check(
      'P2-1b',
      '经 API 闭环 A<->B 被拒绝',
      close.status === 422 && close.json?.error?.code === 'DEPENDENCY_CYCLE',
      close.json,
    )

    await s.call('DELETE', `/api/workspaces/${WS}/assignments/${AS}/tasks/${b.json.id}`)
    await s.call('DELETE', `/api/workspaces/${WS}/assignments/${AS}/tasks/${a.json.id}`)
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  console.log('（P1-1 构建 与 P2-1 数据库触发器 由 npm run build / probe_cycle_trigger.py 单独验证）\n')
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('ABORTED:', e.message)
  process.exit(2)
})
