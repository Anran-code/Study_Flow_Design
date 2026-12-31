// Run from the repository root against a freshly seeded, isolated demo database.
// Requires Vite + API, Playwright and the same Python environment as the worker.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { chromium } = require('playwright')

const origin = process.env.STUDYFLOW_TEST_ORIGIN || 'http://127.0.0.1:5173'
const root = origin + '/api/workspaces/group-a/assignments/group-a-assignment'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const show = (page, text) => page.getByText(text, { exact: false }).first().waitFor()
const navigate = (page, name) => page.getByRole('link', { name, exact: true }).click()

async function login(browser, user) {
  const page = await browser.newPage({ timezoneId: 'UTC' })
  page.setDefaultTimeout(12000)
  await page.goto(origin + '/login')
  await page.fill('input[autocomplete=username]', user)
  await page.fill('input[type=password]', process.env.STUDYFLOW_DEMO_PASSWORD)
  const response = page.waitForResponse('**/auth/login')
  await page.click('button[type=submit]')
  await page.waitForURL('**/workbench')
  await page.context().setExtraHTTPHeaders({'X-StudyFlow-Slot':await page.evaluate(()=>sessionStorage.getItem('sf.slot'))})
  return { page, csrf: (await (await response).json()).csrfToken }
}

async function runPlanning(page, algorithm, revision) {
  const form = page.locator('form:has(select[name=algorithm])')
  await form.locator('select[name=algorithm]').selectOption(algorithm)
  const result = page.waitForResponse('**/planning-runs')
  await button(page, '生成新草案').click()
  const response = await result
  assert.equal(response.status(), 202, await response.text())
  const request = response.request().postDataJSON()
  assert.equal(request.operation, revision ? 'REPLAN' : 'GENERATE')
  assert.equal(request.basePlanRevisionId, revision)
  assert.equal(request.algorithm, algorithm)
  assert.ok(request.planningBoundary.startAt.endsWith('+08:00'))
  runWorker()
}

function runWorker() {
  execFileSync(process.env.STUDYFLOW_TEST_PYTHON || 'python', ['-m', 'backend.app.planning.worker', '--once'], {
    timeout: 30000, windowsHide: true, stdio: 'inherit',
  })
}

async function verify(browser) {
  const { page, csrf } = await login(browser, 'yong')
  const plans = async () => (await page.request.get(root + '/plans')).json()
  const confirm = button(page, '确认')
  const retry = button(page, '用原请求核实是否已生效')
  const refresh = button(page, '刷新当前版本')
  const close = button(page, '关闭')
  await navigate(page, '作业要求确认')
  await page.getByPlaceholder(/提交不少于/).fill('检查计划确认结果')
  await button(page, '添加要求').click()
  await show(page, '还有 1 项要求待确认')
  await navigate(page, '排程与计划确认')
  await show(page, '作业要求或任务已变更')
  assert.equal(await page.getByText('已过期', { exact: true }).count(), 1)
  assert.equal(await confirm.count(), 0)
  const member = (await login(browser, 'li')).page
  await navigate(member, '排程与计划确认')
  await show(member, '请联系小组管理者重新排程')
  assert.equal(await member.locator('select[name=algorithm]').count(), 0)
  await member.close()
  console.log('PASS stale reasons, no stale confirmation, member read-only')

  await runPlanning(page, 'LIGHTWEIGHT', null)
  await show(page, '请先在“作业要求确认”页确认全部要求')
  assert.equal(await confirm.count(), 0)
  await navigate(page, '作业要求确认')
  await confirm.click()
  await button(page, '取消确认').waitFor()
  assert.equal(await page.getByText('还有 1 项要求待确认').count(), 0)
  await navigate(page, '排程与计划确认')
  await runPlanning(page, 'LIGHTWEIGHT', null)
  await confirm.waitFor()
  assert.equal(await confirm.count(), 1)
  assert.equal((await plans()).revisions.length, 0)
  console.log('PASS real worker blocks unconfirmed requirements and generates after confirmation')

  // Only the specified faults are injected. Successful commits and receipts use the real API.
  const requests = []
  let fault = 'violation'
  await page.route('**/plan-confirmations', async route => {
    const req = route.request()
    requests.push({ key: req.headers()['idempotency-key'], body: req.postDataJSON() })
    if (fault === 'violation') return route.fulfill({
      status: 422, json: { error: { code: 'CONSTRAINT_VIOLATION', details: { violations: ['UNKNOWN_AVAILABILITY'] } } },
    })
    if (fault === 'gateway') return route.fulfill({ status: 503, body: 'Unavailable' })
    if (fault === 'normal') return route.continue()
    if (fault === 'afterCommit' || fault === 'disconnect') {
      const committed = await route.fetch()
      assert.equal(committed.status(), 200)
      if (fault === 'disconnect') return route.abort()
    }
    return route.fulfill({ status: 503, json: { error: { code: 'CONFIRMATION_RETRYABLE' } } })
  })
  await confirm.click()
  await show(page, '负责人尚未确认该时段是否可用')
  assert.equal(await page.getByText('UNKNOWN_AVAILABILITY').count(), 0)
  await close.click()
  console.log('PASS Chinese explanation for unknown availability')

  fault = 'gateway'
  await confirm.click()
  await retry.waitFor()
  assert.ok(await confirm.isDisabled())
  fault = 'persistent'
  await retry.click()
  await refresh.click()
  await retry.waitFor()
  await close.click()
  assert.ok(await confirm.isEnabled())
  assert.ok(requests[1].key)
  assert.deepEqual(requests[1], requests[2])
  assert.equal((await plans()).revisions.length, 0)
  console.log('PASS repeated 503, same key and body, refresh and close without re-login')

  fault = 'afterCommit'
  await confirm.click()
  await retry.waitFor()
  fault = 'normal'
  await retry.click()
  await show(page, '已确认：正式版本 v1')
  assert.deepEqual(requests[3], requests[4])
  const v1 = await plans()
  assert.equal(v1.revisions.length, 1)
  console.log('PASS post-commit 503 replay created only v1')

  const edit = await page.request.patch(root + '/tasks/group-a-task', {
    headers: { 'X-CSRF-Token': csrf }, data: { durationSeconds: 5400 },
  })
  assert.equal(edit.status(), 200, await edit.text())
  await button(page, '刷新草案与计划').click()
  await show(page, '正式计划已更新')
  await runPlanning(page, 'CP_SAT', v1.currentRevisionId)
  await confirm.waitFor()
  assert.equal((await plans()).currentRevisionId, v1.currentRevisionId)
  fault = 'persistent'
  await confirm.click()
  await refresh.click()
  await confirm.waitFor()
  assert.ok(await retry.isVisible(), 'v1 belongs to a different draft')
  assert.ok(await confirm.isDisabled())
  assert.equal(await page.getByText(/已确认：正式版本/).count(), 0)
  console.log('PASS refresh keeps unresolved confirmation when only an older plan exists')
  fault = 'disconnect'
  await retry.click()
  await show(page, '请求没有收到响应')
  await refresh.click()
  await show(page, '已确认：正式版本 v2')
  assert.equal(await retry.count(), 0)
  assert.equal(requests.length, 7)
  assert.deepEqual(requests[5], requests[6])
  const history = (await plans()).revisions
  assert.deepEqual(history.map(r => r.number), [1, 2])
  assert.equal(history[1].proposal_id, requests[5].body.proposalId)
  console.log('PASS replan on v1, post-commit disconnect, refresh matched v2 without resubmission')
}

// --fresh exercises the path without a pending or stale draft. AI is disabled
// for this scenario even if a developer has a live key in their environment.
async function verifyFresh(browser) {
  process.env.STUDYFLOW_AI_ENABLED = 'false'
  const { page, csrf } = await login(browser, 'yong')
  const setup = await page.request.post(root + '/plan-proposals/group-a-proposal/withdraw', {
    headers: { 'X-CSRF-Token': csrf },
  })
  assert.ok(setup.ok(), 'Use a fresh isolated demo schema')
  const plans = async () => (await page.request.get(root + '/plans')).json()
  const drafts = async () => (await (await page.request.get(root + '/plan-proposals')).json()).proposals
  const create = button(page, '生成新草案')
  const confirm = button(page, '确认')
  const posted = []
  let id
  await navigate(page, '排程与计划确认')
  await show(page, '首次排程')
  assert.equal(await page.locator('.expired-drafts').count(), 0)
  await page.selectOption('[name=algorithm]', 'LIGHTWEIGHT')

  await page.route('**/planning-runs', async route => {
    posted.push(route.request().postDataJSON())
    if (posted.length === 1) {
      const accepted = await route.fetch()
      assert.equal(accepted.status(), 202)
      id = (await accepted.json()).runId
      return route.abort()
    }
    return route.continue()
  })
  await create.click()
  await button(page, '用原请求核实排程').waitFor()
  assert.ok(await create.isDisabled())
  runWorker()
  const saved = (await drafts()).filter(p => p.status === 'PENDING')
  assert.equal(saved.length, 1)
  assert.equal(saved[0].runId, id)
  assert.equal(posted[0].operation, 'GENERATE')
  assert.equal(posted[0].basePlanRevisionId, null)
  assert.equal(posted[0].assistantEnabled, false)
  await navigate(page, '任务与依赖')
  await navigate(page, '排程与计划确认')
  const response = page.waitForResponse('**/planning-runs')
  await button(page, '用原请求核实排程').click()
  const recovered = await (await response).json()
  assert.deepEqual(posted[1], posted[0])
  assert.equal(recovered.runId, id)
  assert.equal(recovered.proposalId, saved[0].proposalId)
  await confirm.click()
  await show(page, '已确认：正式版本 v1')
  assert.equal((await drafts()).filter(p => p.runId).length, 1)
  const v1 = await plans()
  assert.equal(v1.revisions.length, 1)
  console.log('PASS fresh generation, lost POST response, same intent after navigation, one run and v1')

  await navigate(page, '任务与依赖')
  await button(page, '修改工时').click()
  await page.fill('[name=hours]', '1.5')
  await button(page, '保存工时').click()
  await show(page, '1.5 小时')
  await navigate(page, '排程与计划确认')
  await page.getByRole('heading', { name: '重新排程' }).waitFor()
  assert.equal(await page.locator('.expired-drafts').count(), 0)
  assert.equal(await page.locator('[name=preference]').inputValue(), 'KEEP_CURRENT')
  await page.selectOption('[name=algorithm]', 'CP_SAT')
  await page.selectOption('[name=preference]', 'AI')
  await page.fill('[name=intent]', '尽量不要调整原安排')
  let reads = 0
  await page.route('**/planning-runs/*', async route => {
    if (++reads === 1) return route.fulfill({ status: 503, body: 'Unavailable' })
    return route.continue()
  })
  await create.click()
  await button(page, '继续查询进度').waitFor()
  assert.equal(posted[2].operation, 'REPLAN')
  assert.equal(posted[2].basePlanRevisionId, v1.currentRevisionId)
  assert.ok(posted[2].assistantEnabled && !posted[2].preference)
  assert.notEqual(posted[2].clientRequestId, posted[0].clientRequestId)
  runWorker()
  await button(page, '继续查询进度').click()
  await show(page, '已按“尽量保留原安排”继续排程')
  await show(page, '工时变更')
  const diff = await page.locator('.plan-diff').innerText()
  assert.match(diff, /原安排.*17:00:00.*18:00:00/)
  assert.match(diff, /新安排.*17:00:00.*18:30:00/)
  assert.equal(posted.length, 3)
  assert.equal(reads, 2)
  assert.equal((await plans()).currentRevisionId, v1.currentRevisionId)
  if (process.env.STUDYFLOW_TEST_SCREENSHOT) {
    await page.screenshot({ path: process.env.STUDYFLOW_TEST_SCREENSHOT, fullPage: true })
  }
  await confirm.click()
  await show(page, '已确认：正式版本 v2')
  assert.deepEqual((await plans()).revisions.map(r => r.number), [1, 2])
  assert.equal((await drafts()).filter(p => p.runId).length, 2)
  console.log('PASS normal replan, duration edit, AI fallback, GET retry, exact diff and v2')
}

// Set a near-term manual slot so the real server clock can expire it in the open tab.
async function verifyExpiry(browser) {
  const member = await login(browser, 'li')
  const at = seconds => new Date((Math.floor(Date.now() / 1000) + seconds) * 1000).toISOString()
  const window = { startAt: at(-60), endAt: at(10800) }
  const availability = await member.page.request.put(origin + '/api/me/availability', {
    headers: { 'X-CSRF-Token': member.csrf },
    data: { expectedVersion: 1, replaceRange: window, windows: [window] },
  })
  assert.equal(availability.status(), 200)
  await member.page.close()
  const { page, csrf } = await login(browser, 'yong')
  const start = Math.floor(Date.now() / 1000) + 15
  const response = await page.request.post(root + '/planning-runs', {
    headers: { 'X-CSRF-Token': csrf },
    data: {
      clientRequestId: crypto.randomUUID(), algorithm: 'LIGHTWEIGHT',
      inputMode: 'MANUAL', planningBoundary: window,
      candidateBlocks: [{
        taskId: 'group-a-task', personId: 'li', startAt: new Date(start * 1000).toISOString(),
        endAt: new Date((start + 3600) * 1000).toISOString(),
      }],
    },
  })
  assert.equal(response.status(), 202, await response.text())
  runWorker()
  await navigate(page, '排程与计划确认')
  const confirm = button(page, '确认')
  await confirm.waitFor()
  await show(page, '前确认')
  await page.getByText('任务开始时间已过，请重新排程', { exact: false }).waitFor({ timeout: 22000 })
  assert.equal(await confirm.count(), 0)
  assert.equal((await (await page.request.get(root + '/plans')).json()).revisions.length, 0)

  // A 60-minute task fits in 62 minutes only without the automatic review window.
  const shanghai = minutes => new Date(Date.now() + (8 * 60 + minutes) * 60000).toISOString().slice(0, 16)
  await page.fill('[name=start]', shanghai(0))
  await page.fill('[name=end]', shanghai(62))
  for (const algorithm of ['LIGHTWEIGHT', 'CP_SAT']) {
    await runPlanning(page, algorithm, null)
    const warning = page.getByRole('status').filter({ hasText: '没有可行排程' })
    assert.match(await warning.innerText(), /含 5 分钟确认预留/)
    assert.equal(await confirm.count(), 0)
    console.log('PASS', algorithm, 'explains the five-minute review window')
  }
  await page.fill('[name=end]', shanghai(120))
  await runPlanning(page, 'LIGHTWEIGHT', null)
  await confirm.click()
  await show(page, '已确认：正式版本 v1')
  console.log('PASS live expiry, automatic refresh, regeneration and confirmation of v1')
}

async function main() {
  assert.ok(process.env.STUDYFLOW_DEMO_PASSWORD, 'Set the isolated demo password before running')
  const browser = await chromium.launch({ executablePath: process.env.STUDYFLOW_CHROME })
  try {
    if (process.argv.includes('--expiry')) await verifyExpiry(browser)
    else if (process.argv.includes('--fresh')) await verifyFresh(browser)
    else await verify(browser)
  } finally {
    await browser.close()
  }
}
main().catch(err => { console.error(err); process.exitCode = 1 })
