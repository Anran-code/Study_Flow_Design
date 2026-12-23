// Run against a fresh isolated seed, with the same setup as verify_workspace.cjs.
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const { readFile } = require('node:fs/promises')
const origin = process.env.STUDYFLOW_TEST_ORIGIN
const button = (p, name) => p.getByRole('button', { name, exact: true })

async function login(ctx, name) {
  const p = await ctx.newPage()
  await p.goto(origin+'/login')
  await p.fill('[autocomplete=username]',name)
  await p.fill('[type=password]',process.env.STUDYFLOW_DEMO_PASSWORD)
  await button(p,'登录').click()
  await p.waitForURL('**/workbench')
  await p.locator('.account').getByText(name).waitFor()
  await p.locator('nav a[href="/tasks"]').click()
  await p.locator('.task-detail').waitFor()
  return p
}

async function download(page, file) {
  const ready = page.waitForEvent('download')
  await button(page,'下载 '+file.name).click()
  const result = await ready
  assert.equal(result.suggestedFilename(),file.name)
  assert.deepEqual(await readFile(await result.path()),file.buffer)
}

async function run(browser) {
  const ctx = await browser.newContext()
  ctx.setDefaultTimeout(12000)
  const errors = []
  ctx.on('page',p => p.on('pageerror',err=>errors.push(err.message)))
  const member = await login(ctx,'li')
  const leader = await login(ctx,'yong')
  const file = {name:'调研表 1.csv',mimeType:'text/csv',buffer:Buffer.from('时点,已用座位数\n09:00,48')}
  await button(member,'添加成果').click()
  await button(member,'本地文件').click()
  await member.locator('input[type=file]').setInputFiles(file)
  await button(member,'保存成果').click()
  await download(member,file)
  await leader.reload()
  await download(leader,file)
  await leader.locator('nav a[href="/delivery"]').click()
  await download(leader,file)
  await button(leader,'替换').click()
  const newFile={...file,name:'调研表 2.csv',buffer:Buffer.from('时点,已用座位数\n14:00,96')}
  await leader.locator('input[type=file]').setInputFiles(newFile)
  await button(leader,'保存成果').click()
  await download(leader,newFile)
  await button(leader,'标记为已核验').click()
  await button(leader,'撤销核验').waitFor()
  assert.equal(await button(leader,'替换').count(),0)
  await member.reload()
  await download(member,newFile)
  await leader.locator('nav a[href="/requirements"]').click()
  await leader.getByPlaceholder(/提交不少于/).fill('提交本地附件')
  await button(leader,'添加要求').click()
  await button(leader,'确认').click()
  await button(leader,'取消确认').waitFor()
  await leader.locator('nav a[href="/delivery"]').click()
  await leader.locator('button.check-row').filter({hasText:'提交本地附件'}).click()
  await button(leader,'补交成果').click()
  await button(leader,'本地文件').click()
  const large = {name:'附件上限.dat',mimeType:'application/octet-stream',buffer:Buffer.alloc(20*1024*1024,5)}
  await leader.locator('input[type=file]').setInputFiles(large)
  await button(leader,'保存成果').click()
  await download(leader,large)
  await button(leader,'标记为已核验').click()
  await leader.locator('button.check-row').filter({hasText:'已核验'}).waitFor()
  console.log('PASS 20 MiB requirement supplement and verified coverage')
  assert.deepEqual(errors,[])
  console.log('PASS file upload, Chinese filename, cross-account download, replacement, verification and byte equality')
}

async function main(){
  assert.ok(origin && process.env.STUDYFLOW_DEMO_PASSWORD)
  const browser=await chromium.launch({executablePath:process.env.STUDYFLOW_CHROME})
  try { await run(browser) } finally { await browser.close() }
}
main().catch(e=>{console.error(e);process.exitCode=1})
