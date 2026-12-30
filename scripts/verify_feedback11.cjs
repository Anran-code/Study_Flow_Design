// Run against an isolated seed_demo DB and Vite + API, without a live planning worker.
const { chromium, request } = require('playwright')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const origin = process.env.STUDYFLOW_TEST_ORIGIN
const password = process.env.STUDYFLOW_DEMO_PASSWORD
const root = origin + '/api/workspaces/group-a/assignments/group-a-assignment'
const button = (p, name) => p.getByRole('button', { name, exact: true })

async function verify() {
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) && password)
  const browser = await chromium.launch({ headless: true, executablePath: process.env.STUDYFLOW_CHROMIUM })
  const member = await request.newContext()
  try {
    const leader = await browser.newPage({ viewport: { width: 1440, height: 960 } })
    leader.setDefaultTimeout(15000)
    const errors = []
    leader.on('pageerror', e => errors.push(e.message))
    await leader.goto(origin + '/login')
    await leader.fill('[autocomplete=username]', 'yong')
    await leader.fill('[type=password]', password)
    await button(leader, '登录').click()
    await leader.waitForURL('**/workbench')
    await leader.locator('nav a[href="/plans"]').click()
    await button(leader, '确认').click()
    await leader.getByText(/已确认：正式版本 v1/).waitFor()
    const login = await member.post(origin + '/api/auth/login', { data: { login: 'li', password } })
    const headers = { 'X-CSRF-Token': (await login.json()).csrfToken }
    const original = await (await member.get(root + '/plan-proposals/group-a-proposal')).json()
    const start = Date.parse(original.planningBoundary.startAt) + 1800000
    const expectedInputVersion = (await (await member.get(root + '/my-preference')).json()).inputVersion
    const saved = await member.put(root + '/my-preference', { headers, data: { expectedInputVersion,
      preference: { allowEarlier: false, noticeMinutes: 0, windows: [{ kind: 'PREFER', priority: 'IMPORTANT',
        startAt: new Date(start).toISOString(), endAt: new Date(start + 3600000).toISOString() }] } } })
    assert.equal(saved.status(), 200)
    await leader.reload()
    await leader.getByText('局部重排（可选）').click()
    await leader.locator('[name=adjustTask][value="group-a-task"]').check()
    const accepted = leader.waitForResponse('**/planning-runs')
    await button(leader, '生成新草案').click()
    const queued = await accepted
    assert.equal(queued.status(), 202)
    assert.deepEqual(queued.request().postDataJSON().adjustTaskIds, ['group-a-task'])
    execFileSync(process.env.STUDYFLOW_TEST_PYTHON || 'python', ['-m','backend.app.planning.worker','--once'],
      { windowsHide: true, timeout: 30000, stdio: 'inherit' })
    await leader.getByText(/本次全部满足/).waitFor()
    await leader.getByText(/局部重排从/).waitFor()
    const plans = async () => (await (await member.get(root + '/plans')).json()).revisions
    assert.equal((await plans()).length, 1)
    for (const width of [1440,390]) {
      await leader.setViewportSize({ width, height: 920 })
      assert.ok(await leader.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      if (process.env.STUDYFLOW_SCREENSHOTS) await leader.screenshot({
        path: process.env.STUDYFLOW_SCREENSHOTS + '/scope-' + width + '.png', fullPage: true })
    }
    await button(leader, '确认').click()
    await leader.getByText(/已确认：正式版本 v2/).waitFor()
    assert.equal((await plans()).length, 2)
    assert.deepEqual(errors, [])
    console.log('PASS v1 > member preference via HTTP > scope selection > worker > pending > v2 (1440 / 390)')
  } finally {
    await member.dispose()
    await browser.close()
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1 })
