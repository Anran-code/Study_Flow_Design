// Run only against a newly seeded, isolated demo DB, like verify_plan_review.cjs.
// The script exercises the real UI and writes availability, task and evidence data.
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const origin = process.env.STUDYFLOW_TEST_ORIGIN || 'http://127.0.0.1:5173'
const root = origin + '/api/workspaces/group-a/assignments/group-a-assignment'
const button = (p, name) => p.getByRole('button', { name, exact: true })
const nav = (p, name) => p.locator('nav a[href="/' + name + '"]').click()

async function verify(browser) {
  const p = await browser.newPage({ viewport: { width: 1366, height: 900 }, timezoneId: 'UTC', hasTouch: true })
  p.setDefaultTimeout(9000)
  const errors = []
  p.on('pageerror', e => errors.push(e.message))
  await p.goto(origin + '/login')
  await p.fill('[autocomplete=username]', 'yong')
  await p.fill('[type=password]', process.env.STUDYFLOW_DEMO_PASSWORD)
  const login = p.waitForResponse('**/auth/login')
  await p.click('button[type=submit]')
  await p.waitForURL('**/workbench')
  await nav(p, 'availability')
  await p.context().setExtraHTTPHeaders({'X-StudyFlow-Slot':await p.evaluate(()=>sessionStorage.getItem('sf.slot'))})
  const headers = { 'X-CSRF-Token': (await (await login).json()).csrfToken }
  const get = async path => {
    const response = await p.request.get(path)
    assert.ok(response.ok(), 'GET ' + path)
    return response.json()
  }
  const post = async (path, data) => {
    const response = await p.request.post(root + path, { headers, data })
    assert.ok(response.ok(), await response.text())
    return response.json()
  }
  const base = await get(root + '/tasks')
  assert.deepEqual(base.tasks.map(t => t.id), ['group-a-task'], 'Expected a fresh demo schema')
  assert.equal((await get(root + '/requirements')).requirements.length, 0)
  await button(p, '使用指南').click()
  assert.equal(await p.getByRole('dialog').getByRole('link').count(), 6)
  await p.keyboard.press('Escape')

  // Choose a future week away from the partial-day demo window.
  for (let i = 0; i < 2; i++) await button(p, '下一周 →').click()
  const cols = p.locator('[data-date]')
  const day = await cols.first().getAttribute('data-date')
  const slot = (i, h) => cols.nth(i).locator('.slot').nth(h - 8)
  const save = async () => {
    await button(p, '预览').click()
    await p.getByRole('button', { name: /确认并保存/ }).click()
    await p.getByText('已保存并确认本周可用时间。').waitFor()
    await p.locator('.week-actions button.primary:enabled').waitFor()
  }
  const point = async el => {
    const box = await el.boundingBox()
    return [box.x + box.width / 2, box.y + box.height / 2]
  }
  await p.mouse.move(...await point(slot(0, 9)))
  await p.mouse.down()
  await p.mouse.move(...await point(slot(1, 11)), { steps: 12 })
  await p.mouse.up()
  assert.equal(await p.locator('.slot[aria-pressed=true]').count(), 6)
  const calendar = origin + '/api/me/availability'
  const before = await get(calendar)
  await button(p, '预览').click()
  await p.locator('.window-list').waitFor()
  assert.deepEqual(await get(calendar), before, 'Preview must not write')
  await button(p, '返回编辑').click()
  await save()
  await slot(0, 10).click()
  await save()
  const windows = (await get(calendar)).windows
  assert.deepEqual(windows.filter(w => w.startAt.startsWith(day)).map(w => [w.startAt.slice(11,16), w.endAt.slice(11,16)]),
    [['09:00','10:00'],['11:00','12:00']])
  await slot(1, 8).tap()
  assert.equal(await slot(1, 8).getAttribute('aria-pressed'), 'true')
  await button(p, '重置').click()
  console.log('PASS drag across days, preview without write, edit a saved hour, touch and reset')

  await nav(p, 'requirements')
  await p.getByPlaceholder(/提交不少于/).fill('提交排程演示')
  await button(p, '添加要求').click()
  await button(p, '确认').click()
  await button(p, '取消确认').waitFor()
  await p.getByLabel('只看待确认').check()
  await p.getByText('没有待确认的要求。').waitFor()
  await nav(p, 'tasks')
  await p.locator('.node').first().waitFor()
  await button(p, '新增任务').click()
  const dialog = p.getByRole('dialog')
  await dialog.getByLabel('任务名称').fill('录制讲解')
  await dialog.locator('.choices input').first().check()
  await dialog.locator('.choices input').last().check()
  await button(p, '创建任务').click()
  await p.locator('.node[aria-pressed=true]').filter({ hasText: '录制讲解' }).waitFor()
  await p.locator('.edges > path').waitFor({ state: 'attached' })
  const task = (await get(root + '/tasks')).tasks.find(t => t.title === '录制讲解')
  assert.deepEqual(task.predecessors, ['group-a-task'])
  assert.equal(task.requirementIds.length, 1)
  await button(p, '列表').click()
  await p.getByLabel(/只看我的/).check()
  assert.equal(await p.locator('.task-list button').count(), 1)
  await button(p, '开始任务').click()
  await p.locator('.task-detail .state-IN_PROGRESS').waitFor()
  assert.ok(await button(p, '提交验收').isDisabled())
  console.log('PASS requirement filter, linked task creation, dependency graph, personal list and transitions')

  await nav(p, 'delivery')
  await p.getByRole('button', { name: '缺少证据 1' }).click()
  await p.locator('.coverage .check-row').click()
  await p.getByText(/请联系对应任务负责人/).waitFor()
  await post('/evidence', { label: '讲解链接', url: 'https://example.org/demo', taskIds: [task.id], requirementIds: task.requirementIds })
  await nav(p, 'tasks')
  await nav(p, 'delivery')
  await button(p, '标记为已核验').click()
  await button(p, '撤销核验').waitFor()
  assert.equal((await get(root + '/coverage')).summary.covered, 1)
  await button(p, '撤销核验').click()
  await button(p, '标记为已核验').waitFor()
  assert.equal((await get(root + '/coverage')).summary.unverified, 1)
  await p.setViewportSize({ width: 390, height: 844 })
  await button(p, '打开导航').click()
  await nav(p, 'tasks')
  await p.locator('.node').first().waitFor()
  assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth))
  assert.deepEqual(errors, [])
  console.log('PASS coverage drill-down, verification and reversal, phone navigation')
}

async function main() {
  assert.ok(process.env.STUDYFLOW_DEMO_PASSWORD, 'Set the isolated demo password before running')
  const browser = await chromium.launch({ executablePath: process.env.STUDYFLOW_CHROME })
  try { await verify(browser) } finally { await browser.close() }
}
main().catch(e => { console.error(e); process.exitCode = 1 })
