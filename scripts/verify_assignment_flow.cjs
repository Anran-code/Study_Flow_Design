// Run with a freshly seeded isolated database, API and Vite (no background worker).
// Like verify_plan_review.cjs, use the worker CLI once against the same test schema.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { chromium } = require('playwright')
const origin = process.env.STUDYFLOW_TEST_ORIGIN
const button = (p, name) => p.getByRole('button', { name, exact: true })
const nav = (p, page) => p.locator('nav a[href="/' + page + '"]').click()
const title = '三人作业流程验证'
const errors = []

async function login(browser, login) {
  const p = await browser.newPage()
  p.setDefaultTimeout(13000)
  p.on('pageerror', e => errors.push(e.message))
  p.on('response', r => { if (r.status() >= 400) errors.push(r.status() + ' ' + r.url()) })
  await p.goto(origin + '/login')
  await p.fill('[autocomplete=username]', login)
  await p.fill('[type=password]', process.env.STUDYFLOW_DEMO_PASSWORD)
  await button(p, '登录').click()
  await p.waitForURL('**/workbench')
  return p
}

async function join(browser, account) {
  const p = await login(browser, account)
  await button(p, '接受邀请').click()
  await p.locator('.project-info h2').filter({ hasText: title }).waitFor()
  assert.equal(await p.locator('.workflow').count(), 0)
  return p
}

async function createTask(p, name, member, dependency) {
  await p.locator('.page-header button.primary').click()
  const dialog = p.getByRole('dialog')
  await dialog.getByLabel('任务名称').fill(name)
  await dialog.getByLabel('负责人').selectOption(member)
  await dialog.getByLabel('预计工时').fill('1')
  if (dependency) await dialog.getByLabel(dependency).check()
  await dialog.getByLabel('提交演示报告').check()
  await button(p, '创建任务').click()
  await p.locator('.task-detail h2').filter({ hasText: name }).waitFor()
}

async function giveTime(p) {
  await nav(p, 'availability')
  const tomorrow = new Date(Date.now() + 32 * 3600000).toISOString().slice(0,10)
  await p.locator('.week-grid').waitFor()
  const col = p.locator('[data-date="' + tomorrow + '"]')
  if (!await col.count()) await button(p, '下一周 →').click()
  for (const hour of [9,10,11,12]) await col.locator('.slot').nth(hour - 8).click()
  await button(p, '预览').click()
  await p.getByRole('button', { name: /确认并保存/ }).click()
  await p.getByText('已保存并确认本周可用时间。').waitFor()
  await nav(p, 'workbench')
}

// For an empty isolated database, opt in to the registration path.
const fresh = process.env.STUDYFLOW_REGISTER_THREE === '1'
const memberLogin = fresh ? 'li24' : 'li'
async function run(browser) {
  if (fresh) {
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
    for (const account of ['yong',memberLogin,'dong']) {
      const p = await browser.newPage()
      p.once('dialog', d => d.accept())
      await p.goto(origin+'/login')
      await button(p,'注册').click()
      await p.fill('[autocomplete=username]',account)
      await p.fill('[type=password]',process.env.STUDYFLOW_DEMO_PASSWORD)
      await p.locator('button[type=submit]').click()
      await p.getByText('登录工作区').waitFor()
      await p.close()
    }
    console.log('PASS three registrations without fixtures')
  }
  const leader = await login(browser, 'yong')
  const snapshot = () => leader.evaluate(async () => (await fetch('/api/me/workbench', {
    headers:{'X-StudyFlow-Slot':sessionStorage.getItem('sf.slot')}
  })).json())
  assert.equal((await snapshot()).assignments.length, fresh ? 0 : 2, 'Unexpected initial assignments in isolated database')
  await button(leader, '新建作业').click()
  const modal = leader.getByRole('dialog')
  await modal.getByLabel('作业名称').fill(title)
  await modal.getByLabel('负责小组').selectOption('')
  await modal.getByLabel('新小组名称').fill('演示小组')
  await modal.getByLabel('作业说明').fill('每人负责一项任务')
  await button(leader, '创建作业').click()
  await leader.locator('.project-info h2').filter({ hasText: title }).waitFor()
  const project = async () => (await snapshot()).assignments.find(a => a.title === title)
  await leader.locator('.collection .link').click()
  for (const login of [memberLogin,'dong']) {
    await modal.getByLabel('成员登录名').fill(login)
    await button(leader, '发送邀请').click()
    await modal.locator('.pending-invite').filter({ hasText: login }).waitFor()
  }
  await button(leader, '完成').click()
  const li = await join(browser, memberLogin)
  const dong = await join(browser, 'dong')
  await button(leader, '刷新工作台').click()
  await leader.getByText('3 人协作', { exact:false }).first().waitFor()
  console.log('PASS new assignment and group, two separate accepted invitations, member permissions')

  await nav(leader, 'requirements')
  await leader.getByPlaceholder(/提交不少于/).fill('提交演示报告')
  await button(leader, '添加要求').click()
  await button(leader, '确认').click()
  await button(leader, '取消确认').waitFor()
  await nav(leader, 'tasks')
  await createTask(leader, '整理数据', memberLogin)
  await createTask(leader, '完成图表', 'dong', '整理数据')
  await createTask(leader, '提交报告', 'yong', '完成图表')
  assert.equal((await project()).tasks.length, 3)
  await Promise.all([leader, li, dong].map(giveTime))
  await leader.getByText(/3 \/ 3 人时长足够/).first().waitFor()
  await button(leader, '查看时段明细').click()
  assert.equal(await modal.locator('.calendar-reading').count(), 3)
  await modal.locator('summary').first().click()
  await modal.locator('.window-chips').first().getByText(/09:00 – 13:00/).waitFor()
  await leader.keyboard.press('Escape')
  await li.locator('.personal-focus').getByText('待排程', { exact:true }).waitFor()
  console.log('PASS assignment-specific tasks, dependency chain and three calendar submissions')

  await nav(leader, 'plans')
  const runResponse = leader.waitForResponse('**/planning-runs')
  await button(leader, '生成新草案').click()
  assert.equal((await runResponse).status(), 202)
  execFileSync(process.env.STUDYFLOW_TEST_PYTHON || 'python', ['-m','backend.app.planning.worker','--once'],
    { windowsHide:true, timeout:30000, stdio:'inherit' })
  await button(leader, '确认').waitFor()
  assert.ok((await project()).tasks.every(t => !t.startAt), 'A draft must never appear as published')
  await button(leader, '确认').click()
  await leader.getByText(/已确认：正式版本 v1/).waitFor()
  const planned = (await project()).tasks
  assert.deepEqual(planned.map(t => t.personId), [memberLogin,'dong','yong'])
  assert.ok(planned.every(t => t.startAt && t.endAt))
  await button(li, '刷新工作台').click()
  await li.locator('.personal-focus').getByText(/09:00/).waitFor()
  await button(dong, '刷新工作台').click()
  await dong.locator('.personal-focus').getByText(new RegExp('等待 '+memberLogin+' 完成')).waitFor()
  console.log('PASS worker publication, member time and prerequisite display')

  await button(li, '查看我的任务').click()
  await button(li, '开始任务').click()
  await button(li, '提交验收').waitFor()
  await button(li, '添加成果').click()
  await li.getByLabel('成果名称').fill('首版报告')
  await li.getByLabel('成果链接').fill('https://example.org/report')
  await button(li, '保存成果').click()
  await li.getByText('首版报告').waitFor()
  await button(li, '提交验收').click()
  await li.getByText(/已提交，等待管理者验收/).waitFor()
  assert.equal(await button(li, '验收通过').count(), 0)
  await nav(leader, 'workbench')
  await button(leader, '验收任务').click()
  await leader.getByText('首版报告').waitFor()
  leader.once('dialog', dialog=>dialog.accept('请补充图表来源'))
  await button(leader, '退回修改').click()
  await button(leader, '提交验收').waitFor()
  await nav(li, 'workbench')
  await li.locator('.personal-focus').getByText(/完成后提交验收/).waitFor()
  await button(li, '查看我的任务').click()
  await button(li, '提交验收').click()
  await li.getByText(/已提交，等待管理者验收/).waitFor()
  await nav(leader, 'workbench')
  await button(leader, '验收任务').click()
  await button(leader, '验收通过').click()
  await leader.locator('.task-detail .state-DONE').waitFor()
  await nav(leader, 'delivery')
  await button(leader, '标记为已核验').click()
  await button(leader, '撤销核验').waitFor()
  await button(dong, '刷新工作台').click()
  await dong.locator('.personal-focus').getByText(/按计划开始/).waitFor()
  for (const assignee of [dong,leader]) {
    await nav(assignee, 'workbench')
    if (assignee === leader) await leader.locator('.work-row').filter({ hasText: '提交报告' }).click()
    else await button(assignee, '查看我的任务').click()
    await button(assignee, '开始任务').click()
    await button(assignee, '提交验收').click()
    await assignee.locator('.task-detail .state-REVIEW').waitFor()
    await nav(leader, 'workbench')
    await button(leader, '验收任务').click()
    await button(leader, '验收通过').click()
    await leader.locator('.task-detail .state-DONE').waitFor()
  }
  await nav(leader, 'workbench')
  await button(leader, '结束作业').waitFor()
  await leader.reload()
  await button(leader, '结束作业').waitFor()
  leader.once('dialog',d=>d.accept())
  await button(leader,'结束作业').click()
  await button(leader,'归档').waitFor()
  leader.once('dialog',d=>d.accept())
  await button(leader,'归档').click()
  await leader.getByText(/已归档 · yong/).waitFor()
  leader.once('dialog',d=>d.accept('核对归档材料'))
  await button(leader,'重开作业').click()
  await button(leader,'结束作业').waitFor()
  await button(li,'退出登录').click()
  await li.waitForURL('**/login')
  await leader.reload()
  await button(leader,'结束作业').waitFor()
  assert.ok((await project()).tasks.every(t => t.state === 'DONE'))
  assert.equal((await snapshot()).assignments.filter(a => a.title !== title).flatMap(a => a.tasks).length, fresh ? 0 : 2)
  assert.deepEqual(errors, [])
  console.log('PASS archive and reopen, linked evidence, return, resubmission, acceptance, successor release, all tasks done, original assignments intact')
}

async function main() {
  assert.ok(process.env.STUDYFLOW_DEMO_PASSWORD && origin, 'Set isolated credentials and STUDYFLOW_TEST_ORIGIN')
  const browser = await chromium.launch({ executablePath: process.env.STUDYFLOW_CHROME })
  try { await run(await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'UTC' })) } finally { await browser.close() }
}
main().catch(err => { console.error(err); process.exitCode = 1 })
