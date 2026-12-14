import { chromium } from 'playwright-core'
import { readFile, mkdir } from 'node:fs/promises'
import { strict as assert } from 'node:assert'

const html = await readFile('plugins/usage-monitor/panel.html','utf8')
await mkdir('artifacts', { recursive:true })
const browser = await chromium.launch({channel:'msedge',headless:true})
try {
  const page = await browser.newPage({ viewport:{width:520,height:620}, deviceScaleFactor:2 })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', err => { errors.push(err.message); console.error(err.message) })
  page.on('console', msg => { if(msg.type()==='error') console.error(msg.text()) })
  await page.route('**/*', async route => {
    const url = route.request().url()
    if (url === 'https://test.invalid/') await route.fulfill({contentType:'text/html',
      body:'<style>body{margin:0}iframe{display:block;border:0;width:100%;height:100vh}</style><iframe src="/ui"></iframe>'})
    else if (url === 'https://test.invalid/ui') await route.fulfill({contentType:'text/html',body:html})
    else await route.abort()
  })
  await page.addInitScript(() => {
    if (window.top !== window) return
    window.calls = []
    window.holdRead = true
    let signed = false, group = 'pro'
    window.addEventListener('message', event => {
      const { id, method, params } = event.data
      if (id == null) return
      let result
      if (method === 'ui/initialize') {
        result = { protocolVersion: params.protocolVersion, hostInfo:{name:'mock',version:'1'},
          hostCapabilities:{serverTools:{}},hostContext:{theme:'light',displayMode:window.displayMode ?? 'inline'} }
      } else if (method === 'tools/call') {
        calls.push(params)
        if (params.name === 'connect_account') signed = true
        if (params.name === 'disconnect_account') signed = false
        if (params.name === 'select_group') group = params.arguments.id
        const panel = { sources:[{id:'codex-proxy-rs',name:'Codex Proxy RS'}] }
        if (signed) {
          panel.account = {provider:'codex-proxy-rs',address:'https://test.invalid',username:'demo',group}
          const at = Date.now()
          panel.snapshot = {
            usage:{ at,error:window.stale?'offline':null,data:{totalTokens:12863521,requests:1286,cacheRate:.865,actualCost:32.68,currency:'USD'} },
            rate:{ at:window.delayedRate ? at-60000 : at,error:null,data:.865 },
            quotas:{ at,error:null,data:[
              {id:'pro',name:'模拟分组 Pro',windows:[{period:'daily',used:32.68,limit:50,resetsAt:'2026-12-14T16:00:00Z'}]},
              {id:'other',name:'模拟分组 Plus',windows:[{period:'weekly',used:123,limit:100,resetsAt:null}]},
              {id:'unlimited',name:'一个用于检查窄面板显示的超长分组名称',windows:[]}
            ] }
          }
          if (window.progressive && params.name === 'read_monitor' && !params.arguments.remaining) {
            panel.snapshot.pending = ['rate','quotas']
            panel.snapshot.rate = { at:null, data:null, error:null }
            panel.snapshot.usage.data.cacheRate = null
            panel.snapshot.quotas = { at:null, data:null, error:null }
            window.holdRead = true
            result = {content:[],_meta:{panel}}
            event.source.postMessage({jsonrpc:'2.0',id,result},'*')
            return
          }
        }
        result = {content:[],_meta:{panel}}
        if (params.name === 'read_monitor' && window.holdRead) {
          window.finishRead = () => {
            window.holdRead = false
            window.finishRead = null
            event.source.postMessage({jsonrpc:'2.0',id,result},'*')
          }
          return
        }
      } else result = {}
      event.source.postMessage({jsonrpc:'2.0',id,result},'*')
    })
  })
  await page.clock.install({time:new Date('2026-12-14T02:32:15Z')})
  await page.goto('https://test.invalid/')
  const frame = page.frames()[1]
  const el = s => frame.locator(s)
  await page.waitForFunction(() => !!window.finishRead)
  assert.deepEqual(await el('dd').allTextContents(),['--','--','--','--'])
  assert.ok(await el('#stats').isVisible())
  assert.equal(await el('#badge').innerText(),'更新中')
  await el('main').screenshot({path:'artifacts/loading.png'})
  await page.evaluate(() => window.finishRead())
  await el('form').waitFor()
  await el('main').screenshot({path:'artifacts/account.png'})
  await el('#address').fill('https://test.invalid')
  await el('#username').fill('demo')
  await el('#login').click()
  await el('#stats').waitFor()
  assert.equal(await frame.title(),'$32.68 · 65%')
  assert.equal(await el('#cache').innerText(),'86.5%')
  assert.equal(await el('#tokens').innerText(),'12.86M')
  assert.equal(await el('footer span:visible').count(),1)
  assert.match(await el('footer').innerText(),/更新时间 .*北京时间/)
  await el('main').screenshot({path:'artifacts/overview.png'})
  const accent = () => el('#cost').evaluate(node => getComputedStyle(node).color)
  const gauge = () => el('#meter i').evaluate(node => getComputedStyle(node).backgroundColor)
  const normalWarning = await gauge()
  const callsBefore = await page.evaluate(() => calls.length)
  await el('#palette').click()
  const colors = new Set()
  for (const value of ['jade','ocean','apricot','iris']) {
    await el(`label[data-palette="${value}"]`).click()
    colors.add(await accent())
    assert.equal(await gauge(),normalWarning)
    await el('main').screenshot({path:`artifacts/palette-${value}.png`})
  }
  assert.equal(colors.size,4)
  assert.equal(await page.evaluate(() => calls.length),callsBefore)
  const lightIris = await accent()
  await el('#palettes :checked').press('Escape')
  assert.equal(await el('#palettes').isVisible(),false)
  assert.ok(await el('#palette').evaluate(button => document.activeElement === button))
  await el('h1').click()
  for (const width of [520,375,320,260]) {
    await page.setViewportSize({width,height:620})
    if (width === 320) await page.evaluate(() => document.querySelector('iframe').contentWindow.postMessage({
      jsonrpc:'2.0',method:'ui/notifications/host-context-changed',params:{theme:'dark'}
    },'*'))
    if (width === 320) {
      await frame.waitForFunction(() => document.documentElement.style.colorScheme === 'dark')
      assert.notEqual(await accent(),lightIris)
      assert.equal(await el('#palettes :checked').inputValue(),'iris')
    }
    if (width === 260) await el('#palette').click()
    assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await el('main').screenshot({path:'artifacts/example-'+width+'.png'})
  }
  const reads = () => page.evaluate(() => calls.filter(c => c.name === 'read_monitor').length)
  const beforeOpen = await reads()
  await page.evaluate(() => { window.displayMode = 'fullscreen'; window.progressive = true })
  await page.setViewportSize({width:1280,height:800})
  await frame.goto('https://test.invalid/ui')
  await page.waitForFunction(() => !!window.finishRead)
  assert.equal(await reads(),beforeOpen+2)
  assert.equal(await page.evaluate(() => calls.at(-1).arguments.remaining),2)
  assert.equal(await el('#tokens').innerText(),'12.86M')
  assert.equal(await el('#cache').innerText(),'--')
  assert.equal(await el('#badge').innerText(),'更新中')
  assert.equal(await el('#quotaLabel').innerText(),'正在读取额度…')
  assert.equal(await el('footer span:visible').count(),3)
  await page.evaluate(() => { window.progressive = false; window.finishRead() })
  await el('#badge').getByText('已同步').waitFor()
  assert.equal(await accent(),lightIris)
  assert.equal(await el('#cost').innerText(),'$32.68')
  assert.equal(await el('#groups').inputValue(),'pro')
  for (const width of [1280,720]) {
    await page.setViewportSize({width,height:800})
    assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    const tops = await el('.metrics dt').evaluateAll(labels => labels.map(label => label.getBoundingClientRect().top))
    assert.equal(tops.length,3)
    assert.equal(new Set(tops).size,1)
    assert.ok(await el('#cost').evaluate(node => node.getBoundingClientRect().bottom) <= tops[0])
    assert.ok(await el('footer').evaluate(node => node.getBoundingClientRect().bottom <= innerHeight))
    await el('body').screenshot({path:'artifacts/example-'+width+'.png'})
  }
  const baseline = await reads()
  await page.evaluate(() => window.delayedRate=true)
  await page.clock.fastForward(61000)
  await page.waitForFunction(n => calls.filter(c => c.name === 'read_monitor').length === n+1, baseline)
  await el('#rateTime').waitFor()
  assert.equal(await el('footer span:visible').count(),3)
  await page.evaluate(() => window.delayedRate=false)
  await page.setViewportSize({width:260,height:620})
  await el('#groups').selectOption('unlimited')
  await el('#quotaLabel').getByText('不限额').waitFor()
  assert.ok(await el('#meter').isHidden())
  assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await el('#groups').selectOption('other')
  await el('#quotaLabel').getByText('周额度 123.0%').waitFor()
  assert.match(await el('#left').innerText(),/0\.00/)
  await page.setViewportSize({width:720,height:800})
  await page.evaluate(() => window.stale=true)
  await el('#refresh').click()
  await el('#usageTime').getByText(/旧数据/).waitFor()
  assert.equal(await el('footer span:visible').count(),3)
  assert.ok(await page.evaluate(() => calls.some(c => c.arguments.force)))
  await page.evaluate(() => { window.stale=false; window.holdRead=true })
  await page.clock.fastForward(14*60*60*1000)
  await page.waitForFunction(() => !!window.finishRead)
  assert.deepEqual(await el('dd').allTextContents(),['--','--','--','--'])
  assert.equal(await frame.title(),'今日用量')
  await page.clock.fastForward(31000)
  await el('#badge').getByText('未更新').waitFor()
  assert.ok(await el('#refresh').isEnabled())
  await page.evaluate(() => { window.finishRead=null; window.holdRead=false })
  await el('#refresh').click()
  await el('#badge').getByText('已同步').waitFor()
  assert.equal(await el('#cost').innerText(),'$32.68')
  await el('#settings').click()
  await el('#logout').click()
  await el('#stats').waitFor({state:'hidden'})
  assert.equal(await frame.title(),'今日用量')
  await page.addInitScript(() => {
    if (window.top !== window) Object.defineProperty(window,'localStorage',{
      get() { throw new DOMException('Storage disabled','SecurityError') }
    })
  })
  await frame.goto('https://test.invalid/ui')
  await el('form').waitFor()
  await el('#palette').click()
  assert.equal(await el('#palettes :checked').inputValue(),'jade')
  await el('label[data-palette="iris"]').click()
  assert.equal(await accent(),lightIris)
  assert.deepEqual(errors,[])
  console.log('Mock MCP Apps bridge passed: loading, partial results, sign in, titles, layouts, palettes, storage fallback, group, stale refresh, logout')
} finally { await browser.close() }
