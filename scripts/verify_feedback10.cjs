// Issue #10: member preferences, progress reports and the read-only impact view.
// Run against an isolated seed_demo DB, with API + Vite running and no live worker:
//   STUDYFLOW_TEST_ORIGIN=http://127.0.0.1:5176 \
//   STUDYFLOW_DEMO_PASSWORD=... STUDYFLOW_CHROMIUM=/path/to/chrome \
//   node scripts/verify_feedback10.cjs
// Optional STUDYFLOW_SCREENSHOTS=<dir> saves the three main screens.
const { chromium, request } = require('playwright')
const assert = require('node:assert/strict')

const origin = process.env.STUDYFLOW_TEST_ORIGIN
const password = process.env.STUDYFLOW_DEMO_PASSWORD
const root = origin + '/api/workspaces/group-a/assignments/group-a-assignment'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const shot = async (page, name) => {
  if (process.env.STUDYFLOW_SCREENSHOTS) {
    await page.screenshot({ path: process.env.STUDYFLOW_SCREENSHOTS + '/' + name, fullPage: true })
  }
}

async function login(browser, name) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 950 }, timezoneId: 'Asia/Shanghai' })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  await page.goto(origin + '/login')
  await page.fill('[autocomplete=username]', name)
  await page.fill('[type=password]', password)
  await button(page, '登录').click()
  await page.waitForURL('**/workbench')
  return { context, page }
}

async function verify() {
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) && password)
  assert.ok(process.env.STUDYFLOW_CHROMIUM, 'STUDYFLOW_CHROMIUM is required')
  const browser = await chromium.launch({ headless: true, executablePath: process.env.STUDYFLOW_CHROMIUM })
  const li = await login(browser, 'li')
  try {
    const errors = []
    li.page.on('pageerror', e => errors.push(e.message))
    await li.page.goto(origin + '/preferences')
    await li.page.getByText('还没有偏好时段').waitFor()

    // 1) add a PREFER window and save; reload proves persistence
    await button(li.page, '添加首选时段').click()
    await button(li.page, '保存偏好').click()
    await li.page.getByText(/已保存偏好（作业输入版本/).waitFor()
    assert.ok((await li.page.locator('.pref-window-row select[aria-label="偏好类型"]').inputValue()) === 'PREFER')
    await li.page.reload()
    await li.page.getByText(/已保存/).waitFor()
    assert.equal(await li.page.locator('.pref-window-row').count(), 1)
    await shot(li.page, '10_verify_preferences_saved.png')
    console.log('PASS preference saved and persisted after reload')

    // 2) allow earlier with 30 min notice, then add an AVOID window
    await li.page.getByLabel('接受提前开始的建议').check()
    assert.equal(await li.page.getByLabel('最短提前通知（分钟）').inputValue(), '30')
    await button(li.page, '保存修改').click()
    await li.page.getByText(/已保存偏好（作业输入版本/).waitFor()
    await button(li.page, '添加避开时段').click()
    assert.equal(await li.page.locator('.pref-window-row').count(), 2)
    await button(li.page, '保存修改').click()
    await li.page.getByText(/已保存偏好（作业输入版本/).waitFor()
    assert.ok((await li.page.locator('body').innerText()).includes('2 / 32 条'))
    await shot(li.page, '11_verify_preferences_two_windows.png')
    console.log('PASS allowEarlier noticeMinutes and two preference windows saved')

    // 3) another writer changes a planning input: keep a third unsaved window, bump version
    await button(li.page, '添加首选时段').click()
    assert.equal(await li.page.locator('.pref-window-row').count(), 3)
    const writer = await request.newContext()
    const writerLogin = await writer.post(origin + '/api/auth/login', { data: { login: 'yong', password } })
    assert.equal(writerLogin.status(), 200)
    const csrf = { 'X-CSRF-Token': (await writerLogin.json()).csrfToken }
    const deadline = new Date(Date.now() + 3 * 86400000).toISOString()
    const created = await writer.post(root + '/tasks', { headers: csrf, data: {
      title: '并发测试：另一窗口新增任务', personId: 'yong', durationSeconds: 600,
      deadline, predecessors: [], requirementIds: [],
    } })
    assert.equal(created.status(), 201)
    await writer.dispose()

    await button(li.page, '保存修改').click()
    await li.page.getByText(/作业输入已变化/).waitFor()
    assert.equal(await li.page.locator('.pref-window-row').count(), 3, 'unsaved draft kept on STALE_INPUT')
    await shot(li.page, '12_verify_preferences_stale.png')
    console.log('PASS STALE_INPUT keeps the unsaved draft')

    // 4) refresh to the latest input version and resubmit the same draft
    await button(li.page, '刷新最新版本').click()
    await li.page.getByText(/已刷新到最新版本/).waitFor()
    assert.equal(await li.page.locator('.pref-window-row').count(), 3, 'draft kept after refresh')
    await button(li.page, '保存修改').click()
    await li.page.getByText(/已保存偏好（作业输入版本/).waitFor()
    assert.ok((await li.page.locator('body').innerText()).includes('3 / 32 条'))
    console.log('PASS refreshed and resubmitted the draft')

    // 5) withdraw
    li.page.once('dialog', d => d.accept())
    await button(li.page, '撤回偏好').click()
    await li.page.getByText(/已撤回偏好/).waitFor()
    await li.page.reload()
    await li.page.getByText('还没有偏好时段').waitFor()
    assert.ok((await li.page.locator('body').innerText()).includes('未填写'))
    console.log('PASS preference withdrawn and cleared after reload')

    // 6) owner starts their task and reports remaining work with an unknown handoff
    await li.page.goto(origin + '/tasks')
    await button(li.page, '开始任务').click()
    await button(li.page, '补报进度').waitFor()
    await shot(li.page, '13_verify_tasks_in_progress.png')
    await button(li.page, '补报进度').click()
    await li.page.getByLabel('剩余工时（分钟）').fill('30')
    await li.page.getByLabel('暂时无法估计（标记为「交接时间未知」）').check()
    await button(li.page, '保存补报').click()
    await li.page.getByText('已保存补报').waitFor()
    const ownerText = await li.page.locator('body').innerText()
    assert.ok(ownerText.includes('已补报：剩余 30 分钟 · 预计交接 未知'))
    assert.ok(ownerText.includes('交接未知'))
    await shot(li.page, '14_verify_tasks_progress_saved.png')
    console.log('PASS owner progress report and impact panel')

    // 7) the leader sees the same impact summary and no preference details
    const yong = await login(browser, 'yong')
    yong.page.on('pageerror', e => errors.push(e.message))
    await yong.page.goto(origin + '/tasks')
    await yong.page.getByText('进度与交接影响').waitFor()
    const leaderText = await yong.page.locator('body').innerText()
    assert.ok(leaderText.includes('交接未知'))
    assert.ok(leaderText.includes('已补报：剩余 30 分钟'))
    assert.ok(!leaderText.includes('09:30'), 'leader must not see member preference details')
    await shot(yong.page, '15_verify_tasks_leader_impact.png')
    console.log('PASS leader sees progress impact without preference details')

    assert.deepEqual(errors, [])
    console.log('PASS feedback #10: preferences, STALE_INPUT, progress, impact (1366 x 950)')
  } finally {
    await li.context.close()
    await browser.close()
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1 })
