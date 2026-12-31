// Isolated fresh seed only. Recovery codes remain in memory.
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const origin = process.env.STUDYFLOW_TEST_ORIGIN
const button = (p, name) => p.getByRole('button', { name, exact: true })
async function run(browser) {
  const context = await browser.newContext()
  context.setDefaultTimeout(10000)
  const first = await context.newPage()
  const password = process.env.STUDYFLOW_DEMO_PASSWORD
  async function login(p,user,pass) {
    await p.fill('[autocomplete=username]',user)
    await p.fill('[type=password]',pass)
    await button(p,'登录').click()
    await p.waitForURL('**/workbench')
    await p.locator('.account').getByText(user).waitFor()
  }
  await first.goto(origin+'/login')
  await login(first,'yong',password)
  const popup = context.waitForEvent('page')
  await first.getByText('另开账号').click()
  const second = await popup
  let code
  second.on('dialog',async d=>{code=d.defaultValue();await d.accept()})
  await button(second,'注册').click()
  await second.fill('[autocomplete=username]','new_user')
  await second.fill('[type=password]',password)
  await second.locator('button[type=submit]').click()
  await second.getByText('登录工作区').waitFor()
  assert.ok(code)
  await login(second,'new_user',password)
  await button(second,'退出登录').click()
  await button(second,'找回口令').click()
  await second.fill('[autocomplete=username]','new_user')
  await second.getByLabel('一次性恢复码').fill(code)
  await second.fill('[type=password]',password+'2')
  await second.locator('button[type=submit]').click()
  await second.getByText('登录工作区').waitFor()
  await login(second,'new_user',password+'2')
  await button(second,'修改口令').click()
  await second.fill('input[name=current]',password+'2')
  await second.fill('input[name=password]',password+'3')
  await button(second,'修改并退出所有会话').click()
  await second.waitForURL('**/login')
  await login(second,'new_user',password+'3')
  await first.reload()
  await first.locator('.account').getByText('yong').waitFor()
  console.log('PASS separate tab, registration, recovery, password change, relogin and original session')
}
async function main(){
  assert.ok(origin && process.env.STUDYFLOW_DEMO_PASSWORD)
  const browser=await chromium.launch({executablePath:process.env.STUDYFLOW_CHROME})
  try{await run(browser)}finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1})
