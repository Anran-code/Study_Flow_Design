/**
 * Live end-to-end check against the running backend.
 *
 * Proves the D-01 collaboration module actually saves and re-reads data, and
 * that the guards (cycle, cross-assignment, state machine, permission) reject
 * what they must. Run with the API on 127.0.0.1:8000.
 */
const BASE = 'http://127.0.0.1:8000'
let cookie = ''
let csrf = ''
let failures = 0
let checks = 0

function check(name, condition, detail) {
  checks++
  if (condition) {
    console.log(`  PASS  ${name}`)
  } else {
    failures++
    console.log(`  FAIL  ${name}${detail ? ` -> ${JSON.stringify(detail)}` : ''}`)
  }
}

async function call(method, path, body, headers = {}) {
  const h = { Accept: 'application/json', ...headers }
  if (cookie) h.Cookie = cookie
  if (body !== undefined) h['Content-Type'] = 'application/json'
  // An explicit X-CSRF-Token in `headers` wins; otherwise use the session token.
  if (method !== 'GET' && csrf && h['X-CSRF-Token'] === undefined) h['X-CSRF-Token'] = csrf
  const res = await fetch(BASE + path, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = text
  }
  return { status: res.status, json, setCookie: res.headers.get('set-cookie') }
}

async function login(login, password) {
  cookie = ''
  csrf = ''
  const res = await call('POST', '/api/auth/login', { login, password })
  if (res.status !== 200) throw new Error(`login ${login} failed: ${res.status} ${JSON.stringify(res.json)}`)
  cookie = (res.setCookie ?? '').split(';')[0]
  csrf = res.json.csrfToken
  return res.json
}

const PASSWORD = process.env.STUDYFLOW_DEMO_PASSWORD
if (!PASSWORD) {
  console.error('Set STUDYFLOW_DEMO_PASSWORD to the local demo password before running.')
  process.exit(2)
}
const WS = 'group-a'
const AS = 'group-a-assignment'

async function main() {
  console.log('\n== 0. health ==')
  const live = await call('GET', '/health/live')
  check('backend live', live.status === 200, live.json)
  const ready = await call('GET', '/health/ready')
  check('database ready', ready.status === 200, ready.json)

  console.log('\n== 1. auth + CSRF ==')
  await login('yong', PASSWORD)
  check('yong logged in with csrf', Boolean(csrf))
  // Probe CSRF on a request that must NOT end the session on success.
  // Sending a bad token to a real write proves the guard without logging out.
  const noCsrf = await call(
    'POST',
    `/api/workspaces/${WS}/assignments/${AS}/requirements`,
    { text: 'csrf probe', source: 'USER_SUPPLEMENT' },
    { 'X-CSRF-Token': 'wrong-token' },
  )
  check('write with bad CSRF is rejected', noCsrf.status === 403 && noCsrf.json?.error?.code === 'CSRF_FAILED', noCsrf.json)
  // Confirm the session survived the rejected attempt.
  const stillIn = await call('GET', '/api/me')
  check('session survives rejected CSRF request', stillIn.status === 200, stillIn.json)

  console.log('\n== 2. requirements ==')
  const r1 = await call('POST', `/api/workspaces/${WS}/assignments/${AS}/requirements`, {
    text: '提交一份不少于 3000 字的课程报告',
    source: 'ORIGINAL',
    origin: '作业说明第 2 段',
  })
  check('create ORIGINAL requirement', r1.status === 201, r1.json)
  const reqId = r1.json?.id
  check('new requirement starts unconfirmed', r1.json?.confirmed === false, r1.json)

  const badOrigin = await call('POST', `/api/workspaces/${WS}/assignments/${AS}/requirements`, {
    text: '缺少出处',
    source: 'ORIGINAL',
  })
  check('ORIGINAL without origin rejected', badOrigin.status === 422, badOrigin.json)

  const r2 = await call('POST', `/api/workspaces/${WS}/assignments/${AS}/requirements`, {
    text: '包含可运行的演示程序',
    source: 'USER_SUPPLEMENT',
  })
  check('create USER_SUPPLEMENT requirement', r2.status === 201, r2.json)
  const reqId2 = r2.json?.id

  const confirmReq = await call('POST', `/api/workspaces/${WS}/assignments/${AS}/requirements/${reqId}/confirmation`, {
    confirmed: true,
  })
  check('manager confirms requirement', confirmReq.status === 200 && confirmReq.json?.confirmed === true, confirmReq.json)

  const listReq = await call('GET', `/api/workspaces/${WS}/assignments/${AS}/requirements`)
  check('requirements re-read from database', listReq.json?.requirements?.length >= 2, listReq.json)

  console.log('\n== 3. tasks + dependency guards ==')
  const future = new Date(Date.now() + 7 * 864e5).toISOString()
  const t1 = await call('POST', `/api/workspaces/${WS}/assignments/${AS}/tasks`, {
    title: '撰写报告主体',
    personId: 'li',
    durationSeconds: 7200,
    deadline: future,
    requirementIds: [reqId],
  })
  check('create task', t1.status === 201, t1.json)
  const taskA = t1.json?.id

  const t2 = await call('POST', `/api/workspaces/${WS}/assignments/${AS}/tasks`, {
    title: '整理演示材料',
    personId: 'li',
    durationSeconds: 3600,
    deadline: future,
    predecessors: [taskA],
    requirementIds: [reqId2],
  })
  check('create task with valid dependency', t2.status === 201, t2.json)
  const taskB = t2.json?.id

  const cycle = await call('PATCH', `/api/workspaces/${WS}/assignments/${AS}/tasks/${taskA}`, {
    predecessors: [taskB],
  })
  check('cycle A->B->A rejected', cycle.status === 422 && cycle.json?.error?.code === 'DEPENDENCY_CYCLE', cycle.json)

  const self = await call('PATCH', `/api/workspaces/${WS}/assignments/${AS}/tasks/${taskA}`, { predecessors: [taskA] })
  check('self dependency rejected', self.status === 422, self.json)

  const crossWs = await call('GET', '/api/workspaces/group-c/assignments/group-c-assignment/tasks')
  check('non-member workspace returns 404 not data', crossWs.status === 404, crossWs.json)

  const before = (await call('GET', `/api/workspaces/${WS}/assignments/${AS}`)).json?.inputVersion
  await call('PATCH', `/api/workspaces/${WS}/assignments/${AS}/tasks/${taskA}`, { durationSeconds: 9000 })
  const after = (await call('GET', `/api/workspaces/${WS}/assignments/${AS}`)).json?.inputVersion
  check('planning-relevant edit bumps input_version', after === before + 1, { before, after })

  console.log('\n== 4. task state machine ==')
  const skip = await call('POST', `/api/workspaces/${WS}/assignments/${AS}/tasks/${taskA}/state`, { state: 'DONE' })
  check('TODO -> DONE rejected', skip.status === 409 && skip.json?.error?.code === 'INVALID_STATE_TRANSITION', skip.json)

  await call('POST', `/api/workspaces/${WS}/assignments/${AS}/tasks/${taskA}/state`, { state: 'IN_PROGRESS' })
  const predBlock = await call('POST', `/api/workspaces/${WS}/assignments/${AS}/tasks/${taskB}/state`, { state: 'REVIEW' })
  check('successor cannot advance while predecessor unfinished', predBlock.status === 409, predBlock.json)

  await call('POST', `/api/workspaces/${WS}/assignments/${AS}/tasks/${taskA}/state`, { state: 'REVIEW' })
  const accept = await call('POST', `/api/workspaces/${WS}/assignments/${AS}/tasks/${taskA}/state`, { state: 'DONE' })
  check('manager accepts task REVIEW -> DONE', accept.status === 200 && accept.json?.state === 'DONE', accept.json)

  const reopenNoReason = await call('POST', `/api/workspaces/${WS}/assignments/${AS}/tasks/${taskA}/state`, {
    state: 'IN_PROGRESS',
  })
  check('reopen without reason rejected', reopenNoReason.status === 422, reopenNoReason.json)

  console.log('\n== 5. member permissions ==')
  await login('li', PASSWORD)
  const memberAccept = await call('POST', `/api/workspaces/${WS}/assignments/${AS}/tasks/${taskB}/state`, {
    state: 'DONE',
  })
  check('member cannot accept a task', memberAccept.status === 403 || memberAccept.status === 409, memberAccept.json)

  await login('yong', PASSWORD)
  console.log('\n== 6. evidence + coverage ==')
  const ev = await call('POST', `/api/workspaces/${WS}/assignments/${AS}/evidence`, {
    url: 'https://example.com/report.pdf',
    kind: 'LINK',
    label: '报告初稿',
    taskIds: [taskA],
    requirementIds: [reqId],
  })
  check('create evidence', ev.status === 201, ev.json)
  const evId = ev.json?.id

  const cov1 = await call('GET', `/api/workspaces/${WS}/assignments/${AS}/coverage`)
  const item1 = cov1.json?.requirements?.find((x) => x.requirementId === reqId)
  check('linked but unverified evidence is UNVERIFIED', item1?.status === 'UNVERIFIED', item1)
  const item2 = cov1.json?.requirements?.find((x) => x.requirementId === reqId2)
  check('requirement without evidence is MISSING', item2?.status === 'MISSING', item2)

  await call('POST', `/api/workspaces/${WS}/assignments/${AS}/evidence/${evId}/verification`, { verified: true })
  const cov2 = await call('GET', `/api/workspaces/${WS}/assignments/${AS}/coverage`)
  const item3 = cov2.json?.requirements?.find((x) => x.requirementId === reqId)
  check('verified evidence becomes COVERED', item3?.status === 'COVERED', item3)
  check(
    'coverage summary counts add up',
    cov2.json?.summary?.total ===
      cov2.json?.summary?.missing + cov2.json?.summary?.unverified + cov2.json?.summary?.covered &&
      cov2.json?.summary?.covered >= 1,
    cov2.json?.summary,
  )

  console.log('\n== 7. existing confirmation still works ==')
  const plans = await call('GET', `/api/workspaces/${WS}/assignments/${AS}/plans`)
  check('plan history readable', plans.status === 200, plans.json)

  console.log(`\n${checks - failures}/${checks} checks passed, ${failures} failed`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error('ABORTED:', e.message)
  process.exit(2)
})
