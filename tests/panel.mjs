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
    if (window.top !== window) {
      Object.defineProperty(navigator, 'clipboard', {value:{ async writeText(value) {
        if (window.blockCopy) throw new Error('Clipboard unavailable')
        window.copied = value
      } }})
      return
    }
    window.calls = []
    window.holdRead = true
    window.accounts = []
    window.activeId = ''
    const makeId = (provider, address, username) => {
      let hash = 2166136261
      const text = provider + '|' + address.replace(/\/+$/, '') + '|' + username
      for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
      return (hash >>> 0).toString(16).padStart(8, '0').repeat(2)
    }
    window.addEventListener('message', event => {
      const { id, method, params } = event.data
      if (id == null) return
      let result
      if (method === 'ui/initialize') {
        result = { protocolVersion: params.protocolVersion, hostInfo:{name:'mock',version:'1'},
          hostCapabilities:{serverTools:{}},hostContext:{theme:'light',displayMode:window.displayMode ?? 'inline'} }
      } else if (method === 'tools/call') {
        calls.push(params)
        const panel = { sources:[{id:'codex-proxy-rs',name:'Codex Proxy RS'}] }
        if (window.actionError && ['connect_account','switch_account','disconnect_account','select_group'].includes(params.name)) {
          panel.error = window.actionError
          event.source.postMessage({jsonrpc:'2.0',id,result:{content:[],_meta:{panel}}},'*')
          return
        }
        if (params.name === 'connect_account') {
          const { provider, address, username, autoLogin } = params.arguments
          const accId = makeId(provider, address, username)
          const existing = window.accounts.find(a => a.id === accId)
          if (existing) Object.assign(existing, { address, username, autoLogin })
          else window.accounts.push({ id: accId, provider, address, username, autoLogin, group: 'pro' })
          window.activeId = accId
        }
        if (params.name === 'switch_account') {
          if (window.accounts.some(a => a.id === params.arguments.id)) window.activeId = params.arguments.id
        }
        if (params.name === 'disconnect_account') {
          const targetId = params.arguments?.id
          if (params.arguments?.forgetOnly) {
            window.accounts.find(a => a.id === targetId).autoLogin = false
          } else if (params.arguments?.all || !targetId) {
            window.accounts = []
            window.activeId = ''
          } else {
            const idx = window.accounts.findIndex(a => a.id === targetId)
            if (idx !== -1) {
              window.accounts.splice(idx, 1)
              if (window.activeId === targetId) window.activeId = window.accounts[idx]?.id ?? window.accounts[idx - 1]?.id ?? ''
            }
          }
        }
        if (params.name === 'select_group') {
          const active = window.accounts.find(a => a.id === window.activeId)
          if (active) active.group = params.arguments.id
        }
        const active = window.accounts.find(a => a.id === window.activeId)
        if (active) {
          if (params.arguments.detail) {
            const detail = { accountId:active.id, at:Date.now(), ...window.insights[params.arguments.detail] }
            event.source.postMessage({jsonrpc:'2.0',id,result:{content:[],_meta:{detail}}},'*')
            return
          }
          panel.account = { ...active }
          panel.accounts = window.accounts.map(a => ({ ...a }))
          const at = Date.now()
          const perCost = window.accountCosts?.[active.username]
          panel.snapshot = {
            usage:{ at:window.stale ? at-120000 : at,error:window.stale?'offline':null,
              data:{totalTokens:12863521,requests:1286,cacheRate:.865,actualCost:perCost ?? window.cost ?? 32.68,currency:'USD'} },
            rate:{ at:window.delayedRate ? at-60000 : at,error:window.staleRate?'offline':null,data:.865 },
            quotas:{ at,error:window.staleQuota?'offline':null,data:[
              {id:'pro',name:'模拟分组 Pro',windows:window.customWindows ?? [{period:'daily',used:window.used ?? 32.68,limit:50,resetsAt:'2026-12-14T16:00:00Z'}]},
              {id:'other',name:'模拟分组 Plus',windows:[{period:'weekly',used:123,limit:100,resetsAt:null}]},
              {id:'unlimited',name:'一个用于检查窄面板显示的超长分组名称',windows:[]}
            ] }
          }
          if (window.insights) {
            Object.assign(panel.snapshot.usage.data,window.insights.cost)
            panel.snapshot.health = {at,error:null,data:window.insights.health}
          }
          if (window.multiPeriod) panel.snapshot.quotas.data[0].windows.push({period:'weekly',used:75,limit:200,resetsAt:'2026-12-20T16:00:00Z'})
          if (window.progressive && params.name === 'read_monitor' && !params.arguments.remaining) {
            if (window.progressive === 'cached') {
              panel.snapshot.pending = ['usage','rate','quotas']
            } else {
              panel.snapshot.pending = ['rate','quotas']
              panel.snapshot.rate = { at:null, data:null, error:null }
              panel.snapshot.usage.data.cacheRate = null
              panel.snapshot.quotas = { at:null, data:null, error:null }
            }
            window.holdRead = true
            result = {content:[],_meta:{panel}}
            event.source.postMessage({jsonrpc:'2.0',id,result},'*')
            return
          }
          if (window.expired === true || window.expired === active.username) {
            delete panel.snapshot
            panel.error = 'expired'
          }
        }
        result = {content:[],_meta:{panel}}
        if (params.name === 'select_group' && window.holdGroup) {
          window.finishGroup = () => {
            window.holdGroup = false
            event.source.postMessage({jsonrpc:'2.0',id,result},'*')
          }
          return
        }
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
  await page.clock.pauseAt(new Date('2026-12-14T02:32:20Z'))
  await page.goto('https://test.invalid/')
  const frame = page.frames()[1]
  const el = (s, o) => frame.locator(s, o)
  await page.waitForFunction(() => !!window.finishRead)
  assert.deepEqual(await el('#stats dd').allTextContents(),['--','--','--','--'])
  assert.ok(await el('#stats').isVisible())
  assert.equal(await el('#badge').innerText(),'更新中')
  await el('main').screenshot({path:'artifacts/loading.png'})
  await page.evaluate(() => window.finishRead())
  await el('form').waitFor()
  assert.equal(await el('form h2').innerText(),'连接账号')
  assert.ok(await el('dialog').isHidden())
  assert.ok(await el('#clearAccount').isHidden())
  assert.ok(await el('#provider').isHidden())
  assert.equal(await el('#providerName').innerText(),'Codex Proxy RS')
  assert.equal(await el('#autoLogin').isChecked(),false)
  await el('main').screenshot({path:'artifacts/account.png'})
  await el('#address').fill('https://test.invalid')
  await el('#username').fill('demo')
  await el('#autoLogin').check()
  await el('#login').click()
  await el('#stats').waitFor()
  assert.deepEqual(await page.evaluate(() => calls.find(c => c.name === 'connect_account').arguments), {
    provider:'codex-proxy-rs', address:'https://test.invalid', username:'demo', autoLogin:true
  })
  assert.equal(await frame.title(),'$32.68 · 65%')
  assert.equal(await el('#cache').innerText(),'86.5%')
  assert.equal(await el('#cache').getAttribute('title'),'86.5%')
  assert.equal(await el('#tokens').innerText(),'12.86M')
  assert.equal(await el('#left').innerText(),'$17.32')
  assert.equal(await el('#ratio').innerText(),'已用 65.4%')
  assert.equal(await el('#spent').innerText(),'已用 $32.68 / $50.00')
  assert.match(await el('#reset').innerText(),/13小时28分后重置/)
  assert.match(await el('#reset').getAttribute('title'),/00:00 重置（北京时间）/)
  assert.ok(await el('#meterPace').isVisible())
  assert.ok(await el('#paceMode').isDisabled())
  assert.equal(await el('#forecast').innerText(),'预计 16:07 用完')
  assert.equal(await el('#forecast').getAttribute('data-tone'),'orange')
  assert.equal(await el('#paceLegend').innerText(),'周期已过 43.9%')
  assert.equal(await el('footer').innerText(),'刚刚更新')
  assert.match(await el('footer').getAttribute('title'),/用量 10:32:.*北京时间/)
  await el('main').screenshot({path:'artifacts/overview.png'})
  const accent = () => el('.logo').evaluate(node => getComputedStyle(node).fill)
  const gauge = () => el('#meter i').evaluate(node => getComputedStyle(node).backgroundColor)
  const checkGlass = async enabled => {
    assert.equal(await el('#glass').getAttribute('aria-checked'), String(enabled))
    assert.equal(await el('.waves').isVisible(), enabled)
    assert.equal(await el('#meter i').evaluate(node => getComputedStyle(node).backgroundImage !== 'none'), enabled)
    const track = await el('#meter').boundingBox()
    const mark = await el('#meterPace').boundingBox()
    assert.equal(mark.y >= track.y + track.height, enabled)
    assert.ok(Math.abs(mark.x + mark.width / 2 - track.x - track.width * .439) < 1)
  }
  await checkGlass(true)
  await page.emulateMedia({forcedColors:'active'})
  assert.ok(await el('.waves').isHidden())
  assert.ok(await el('#meterPace').isVisible())
  assert.equal(await el('#meter i').evaluate(node => getComputedStyle(node).backgroundImage),'none')
  await page.emulateMedia({forcedColors:'none'})
  const callsBefore = await page.evaluate(() => calls.length)
  const setHostTheme = theme => page.evaluate(theme => document.querySelector('iframe').contentWindow.postMessage({
    jsonrpc:'2.0',method:'ui/notifications/host-context-changed',params:{theme}
  },'*'),theme)
  const chooseTheme = async value => {
    await el('#theme').click()
    await el(`#themes label:has(input[value="${value}"])`).click()
    await el('#themes').waitFor({state:'hidden'})
    assert.equal(await el('#themes :checked').inputValue(),value)
  }
  assert.equal(await el('#themes :checked').inputValue(),'auto')
  assert.equal(await el('#themeLabel').innerText(),'跟随')
  await el('#theme').click()
  await el('#themes :checked').press('ArrowDown')
  assert.equal(await el('#themeLabel').innerText(),'浅色')
  await el('#themes :checked').press('Escape')
  assert.ok(await el('#theme').evaluate(button => document.activeElement === button))
  await setHostTheme('dark')
  await el('#theme').click()
  await el('#palette').click()
  assert.ok(await el('#themes').isHidden())
  await el('#palette').click()
  assert.equal(await frame.evaluate(() => document.documentElement.style.colorScheme),'light')
  await chooseTheme('auto')
  assert.equal(await frame.evaluate(() => document.documentElement.style.colorScheme),'dark')
  await setHostTheme('light')
  await frame.waitForFunction(() => document.documentElement.style.colorScheme === 'light')
  assert.equal(await el('#palettes :checked').inputValue(),'sea')
  const colors = new Map()
  const postcards = ['sea','forest','dusk']
  assert.deepEqual(await el('#palettes label').allTextContents(),['晴海蓝','松针绿','暮光紫'])
  for (const value of postcards) {
    const initialTop = (await el('#cost').boundingBox()).y
    await el('#palette').click()
    assert.equal((await el('#cost').boundingBox()).y,initialTop)
    await el(`label[data-palette="${value}"]`).click()
    await el('#palettes').waitFor({state:'hidden'})
    const meterColor = await gauge()
    colors.set(value,meterColor)
    assert.ok(await el(`.postcard .${value}`).isVisible())
    assert.equal(meterColor,await accent())
    assert.notEqual(meterColor,await el('#cost').evaluate(node => getComputedStyle(node).color))
    await el('main').screenshot({path:`artifacts/palette-${value}.png`})
  }
  assert.equal(new Set(colors.values()).size,3)
  assert.equal(await page.evaluate(() => calls.length),callsBefore)
  const lightDusk = colors.get('dusk')
  const checkPostcards = async mode => {
    for (const value of postcards) {
      await el('#palette').click()
      await el(`label[data-palette="${value}"]`).click()
      assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      if (mode === 'dark') assert.notEqual(await gauge(),colors.get(value))
      else assert.equal(await gauge(),colors.get(value))
      await el('main').screenshot({path:`artifacts/palette-${value}-${mode}.png`})
    }
  }
  await el('#palette').click()
  await el('#palettes :checked').press('ArrowUp')
  assert.equal(await el('#palettes :checked').inputValue(),'forest')
  await el('#palettes :checked').press('ArrowDown')
  await el('#palettes :checked').press('Escape')
  assert.equal(await el('#palettes').isVisible(),false)
  assert.ok(await el('#palette').evaluate(button => document.activeElement === button))
  await el('#palette').click()
  await el('h1').click()
  assert.ok(await el('#palettes').isHidden())
  for (const width of [520,375,320,260]) {
    await page.setViewportSize({width,height:620})
    assert.equal(await el('#themeLabel').isVisible(),width > 335)
    await el('#theme').click()
    const menu = await el('#themes').boundingBox()
    assert.ok(menu.x >= 0 && menu.x + menu.width <= width,'theme menu fits at ' + width)
    await el('main').screenshot({path:`artifacts/theme-menu-${width}.png`})
    await el('h1').click()
    assert.ok(await el('#themes').isHidden())
    if (width === 320) {
      await setHostTheme('dark')
      await frame.waitForFunction(() => document.documentElement.style.colorScheme === 'dark')
      assert.notEqual(await accent(),lightDusk)
      assert.equal(await el('#palettes :checked').inputValue(),'dusk')
    }
    const values = await el('.metrics dd').evaluateAll(items => items.map(item => item.getBoundingClientRect().top))
    assert.equal(new Set(values).size,1,'metric alignment at ' + width)
    const headerHeights = await el('header :is(#theme,#palette,#refresh,#settings)').evaluateAll(items =>
      items.map(item => Math.round(item.getBoundingClientRect().height)))
    assert.equal(new Set(headerHeights).size,1,'uniform header button heights at ' + width)
    if (width === 260) {
      await checkPostcards('dark')
      await el('#palette').click()
      await el('main').screenshot({path:'artifacts/choices.png'})
      await el('#palette').click()
    }
    assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await el('main').screenshot({path:'artifacts/example-'+width+'.png'})
  }
  const footerTopBeforeCopy = (await el('footer').boundingBox()).y
  await el('#tokens').click()
  assert.equal(await frame.evaluate(() => window.copied),'12863521')
  assert.equal(await el('#tokenCopy').innerText(),'已复制')
  assert.equal((await el('footer').boundingBox()).y,footerTopBeforeCopy,'copy toast should not shift layout')
  const overviewBox = await el('.overview').boundingBox()
  const toastBox = await el('#tokenCopy').boundingBox()
  assert.ok(toastBox.y + toastBox.height <= overviewBox.y + overviewBox.height,'copy toast should not be clipped')
  await frame.evaluate(() => window.blockCopy=true)
  await el('#tokens').click()
  await el('#tokenCopy').getByText(/请手动复制 12863521/).waitFor()
  const checkMasked = async () => {
    assert.doesNotMatch(await frame.title(),/\$/)
    assert.doesNotMatch(await el('#stats').evaluate(node=>node.outerHTML),/32\.68|17\.32|50\.00|125\.00/)
    assert.match(await el('#cost').innerText(),/••/)
  }
  await el('#privacy').click()
  await checkMasked()
  await chooseTheme('dark')
  await el('#palette').click()
  await el('#palettes :checked').press('Tab')
  assert.ok(await el('#glass').evaluate(node => document.activeElement === node))
  await el('#glass').press('Space')
  await checkGlass(false)
  await el('#glass').press('Escape')
  assert.ok(await el('#palettes').isHidden())
  await checkMasked()
  assert.equal(await page.evaluate(() => calls.length),callsBefore)
  const reads = () => page.evaluate(() => calls.filter(c => c.name === 'read_monitor').length)
  const beforeOpen = await reads()
  await page.evaluate(() => { window.displayMode = 'fullscreen'; window.progressive = true })
  await page.setViewportSize({width:1280,height:800})
  await frame.goto('https://test.invalid/ui')
  await page.waitForFunction(() => !!window.finishRead)
  assert.equal(await el('#themes :checked').inputValue(),'dark')
  assert.equal(await frame.evaluate(() => document.documentElement.style.colorScheme),'dark')
  await chooseTheme('auto')
  assert.equal(await reads(),beforeOpen+2)
  assert.equal(await page.evaluate(() => calls.at(-1).arguments.remaining),2)
  assert.equal(await el('#tokens').innerText(),'12.86M')
  assert.equal(await el('#cache').innerText(),'--')
  assert.equal(await el('#badge').innerText(),'更新中')
  assert.equal(await el('#quotaLabel').innerText(),'正在读取额度…')
  assert.equal(await el('footer').innerText(),'刚刚更新 · 更新中')
  assert.equal(await el('footer').getAttribute('data-detail'),'true')
  assert.match(await el('footer').getAttribute('title'),/缓存率 -- · 更新中/)
  await page.evaluate(() => { window.progressive = false; window.finishRead() })
  await el('#badge').getByText('已同步').waitFor()
  assert.equal(await accent(),lightDusk)
  await checkGlass(false)
  await el('#palette').click()
  await el('#glass').click()
  await el('#palette').click()
  await checkGlass(true)
  await checkMasked()
  await el('#privacy').click()
  assert.equal(await el('#cost').innerText(),'$32.68')
  assert.equal(await el('#groups').inputValue(),'pro')
  for (const width of [1280,720]) {
    await page.setViewportSize({width,height:600})
    assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.equal(await el('#headerAccount').innerText(),'demo')
    assert.match(await el('#settings').getAttribute('title'),/demo/)
    const tops = await el('.metrics dt').evaluateAll(labels => labels.map(label => label.getBoundingClientRect().top))
    assert.equal(tops.length,3)
    assert.equal(new Set(tops).size,1)
    assert.ok(await el('#cost').evaluate(node => node.getBoundingClientRect().bottom) <= tops[0])
    assert.ok((await el('.landscape').boundingBox()).x < (await el('.quota').boundingBox()).x)
    assert.ok(await el('footer').evaluate(node => node.getBoundingClientRect().bottom <= innerHeight))
    if (width === 720) {
      await checkPostcards('wide')
      await el('#palette').click()
      const triggerBox = await el('#palette').boundingBox()
      const menuBox = await el('#palettes').boundingBox()
      assert.ok(Math.abs((triggerBox.x + triggerBox.width) - (menuBox.x + menuBox.width)) <= 2,'palettes aligned to trigger')
      await el('body').screenshot({path:'artifacts/palette-popover-720.png'})
      await el('#palette').click()
    }
    await el('body').screenshot({path:'artifacts/example-'+width+'.png'})
  }
  const baseline = await reads()
  await page.evaluate(() => window.delayedRate=true)
  await page.clock.fastForward(61000)
  await page.waitForFunction(n => calls.filter(c => c.name === 'read_monitor').length === n+1, baseline)
  assert.equal(await el('footer').innerText(),'刚刚更新')
  assert.match(await el('footer').getAttribute('title'),/缓存率 10:32:/)
  await page.evaluate(() => { window.delayedRate=false; window.progressive='cached' })
  await el('#refresh').click()
  await page.waitForFunction(() => !!window.finishRead)
  assert.equal(await el('#badge').innerText(),'更新中')
  assert.equal(await el('#tokens').innerText(),'12.86M')
  assert.deepEqual(await el('.usageState, #rateState, #quotaState').allTextContents(),['','',''])
  assert.equal(await el('footer').innerText(),'刚刚更新 · 更新中')
  assert.match(await el('footer').getAttribute('title'),/用量 10:33:.*缓存率 10:33:.*额度 10:33:.*北京时间/)
  await page.evaluate(() => { window.progressive=false; window.finishRead() })
  await el('#badge').getByText('已同步').waitFor()
  assert.equal(await el('footer').innerText(),'刚刚更新')
  const refreshWith = async values => {
    await page.evaluate(options => Object.assign(window, options), values)
    await el('#refresh').click()
    await el('#refresh:enabled').waitFor()
  }
  await refreshWith({used:40})
  assert.match(await el('#quotaLabel').innerText(),/即将用尽/)
  const warningColor = await gauge()
  assert.notEqual(warningColor,lightDusk)
  await el('#palette').click()
  await el('label[data-palette="forest"]').click()
  assert.equal(await gauge(),warningColor)
  assert.notEqual(warningColor,await accent())
  await el('#palette').click()
  await el('label[data-palette="dusk"]').click()
  await refreshWith({used:47.5})
  assert.match(await el('#quotaLabel').innerText(),/余额不足/)
  assert.notEqual(await gauge(),warningColor)
  await refreshWith({used:49.99})
  assert.equal(await el('#left').innerText(),'$0.01')
  await refreshWith({cost:.004,used:49.98,multiPeriod:true})
  assert.equal(await el('#cost').innerText(),'<$0.01')
  assert.equal(await el('#cost').getAttribute('title'),'$0.004')
  assert.equal(await el('#ratio').innerText(),'已用 99.96%')
  assert.equal(await el('#left').innerText(),'$0.02')
  assert.equal(await frame.title(),'<$0.01 · 99.96%')
  assert.equal(await el('#otherPreview').innerText(),'周额度 37.5%')
  await el('#otherPeriods summary').click()
  assert.match(await el('#periodList').innerText(),/周额度 · 剩余 \$125\.00 · 已用 37\.5%/)
  assert.match(await el('#periodList').innerText(),/预计 12\/15 用完/)
  assert.match(await el('#periodList').innerText(),/6天13小时后重置/)
  assert.equal(await el('#periodList .mini-meter').count(),1)
  assert.equal(await el('#periodList .mini-meter .meter-pace').count(),1)
  assert.ok(await el('#periodList .mini-meter i').evaluate(node => getComputedStyle(node).backgroundImage !== 'none'))
  assert.equal(await el('#periodList .period-pace-btn').innerText(),'已过6.3%')
  await el('#periodList .period-pace-btn').click()
  assert.equal(await el('#periodList .period-pace-btn').innerText(),'1/7天')
  assert.match(await el('#periodList').innerText(),/预计 12\/16 用完/)
  await el('#periodList .period-pace-btn').click()
  assert.equal(await el('#periodList .period-pace-btn').innerText(),'已过6.3%')
  assert.ok(await el('footer').evaluate(node => node.getBoundingClientRect().bottom <= innerHeight))
  await el('body').screenshot({path:'artifacts/periods.png'})
  await refreshWith({stale:true,cost:9999.99})
  assert.ok(await el('#periodList').isVisible())
  assert.ok(await el('#retry').isVisible())
  assert.equal(await el('#cost').innerText(),'$9,999.99')
  assert.ok(await el('footer').evaluate(node => node.getBoundingClientRect().bottom <= innerHeight))
  await el('body').screenshot({path:'artifacts/stale-error-720.png'})
  await page.evaluate(() => window.stale=false)
  await el('#retry').click()
  await el('#error').waitFor({state:'hidden'})
  await el('#privacy').click()
  await refreshWith({cost:32.68,used:32.68,stale:false})
  await checkMasked()
  assert.match(await el('#periodList').innerText(),/••/)
  await el('body').screenshot({path:'artifacts/privacy.png'})
  await el('#privacy').click()
  await refreshWith({cost:0,used:50,multiPeriod:false})
  assert.equal(await el('#cost').innerText(),'$0.00')
  assert.equal(await el('#balanceLabel').innerText(),'已用尽')
  assert.ok(await el('#meterPace').isVisible())
  assert.equal(await el('#forecast').innerText(),'')
  assert.ok(await el('#otherPeriods').isHidden())
  // Weekly-only scenarios: healthy pace ("本周期够用"), realtime/day toggle, over-pace date, same-day exhaustion, and cold-start suppression.
  await refreshWith({cost:20,customWindows:[{period:'weekly',used:40,limit:200,resetsAt:'2026-12-18T16:00:00Z'}]})
  assert.equal(await el('#quotaLabel').innerText(),'周额度')
  assert.ok(await el('#meterPace').isVisible())
  assert.ok(await el('#paceMode').isEnabled())
  assert.equal(await el('#forecast').innerText(),'本周期够用')
  assert.equal(await el('#forecast').getAttribute('data-tone'),'safe')
  assert.match(await el('#paceLegend').innerText(),/周期已过 34\.9%/)
  assert.ok(await el('footer').evaluate(node => node.getBoundingClientRect().bottom <= innerHeight))
  await el('body').screenshot({path:'artifacts/weekly-sufficient-720.png'})
  // 40% used on Day 3: realtime (34.9%) forecasts 12/18; switching to day mode (3/7 = 42.9%) flips to "本周期够用" without extra calls.
  await refreshWith({cost:80,customWindows:[{period:'weekly',used:80,limit:200,resetsAt:'2026-12-18T16:00:00Z'}]})
  const callsBeforePaceToggle = await page.evaluate(() => calls.length)
  assert.equal(await el('#forecast').innerText(),'预计 12/18 用完')
  assert.equal(await el('#forecast').getAttribute('data-tone'),'orange')
  await el('#paceMode').click()
  assert.equal(await page.evaluate(() => calls.length),callsBeforePaceToggle)
  assert.equal(await el('#paceLegend').innerText(),'第 3/7 天')
  assert.equal(await el('#forecast').innerText(),'本周期够用')
  assert.equal(await el('#forecast').getAttribute('data-tone'),'safe')
  await el('body').screenshot({path:'artifacts/weekly-daymode-720.png'})
  await el('#paceMode').click()
  assert.equal(await el('#paceLegend').innerText(),'周期已过 34.9%')
  assert.equal(await el('#forecast').innerText(),'预计 12/18 用完')
  await refreshWith({cost:120,customWindows:[{period:'weekly',used:120,limit:200,resetsAt:'2026-12-18T16:00:00Z'}]})
  assert.equal(await el('#forecast').innerText(),'预计 12/16 用完')
  assert.equal(await el('#forecast').getAttribute('data-tone'),'orange')
  await el('body').screenshot({path:'artifacts/weekly-exhaust-720.png'})
  await refreshWith({cost:150,customWindows:[{period:'weekly',used:150,limit:200,resetsAt:'2026-12-20T16:00:00Z'}]})
  assert.match(await el('#forecast').innerText(),/^预计今日 \d{2}:\d{2} 用完$/)
  await refreshWith({cost:10,customWindows:[{period:'weekly',used:10,limit:200,resetsAt:'2026-12-21T00:00:00Z'}]})
  assert.ok(await el('#meterPace').isVisible())
  assert.equal(await el('#forecast').innerText(),'')
  // In day mode, even early Day 1 (cold-start in realtime) immediately forecasts by day budget.
  await el('#paceMode').click()
  assert.equal(await el('#paceLegend').innerText(),'第 1/7 天')
  assert.equal(await el('#forecast').innerText(),'本周期够用')
  await el('#paceMode').click()
  await refreshWith({cost:32.68,used:32.68,customWindows:null,holdGroup:true})
  await page.setViewportSize({width:260,height:620})
  await el('#groups').selectOption('other')
  await page.waitForFunction(() => !!window.finishGroup)
  assert.ok(await el('#quotaValues').isHidden())
  assert.equal(await el('#quotaLabel').innerText(),'正在切换分组…')
  assert.equal(await frame.title(),'$32.68')
  await el('#privacy').click()
  await checkMasked()
  assert.ok(await el('#quotaValues').isHidden())
  await el('#privacy').click()
  await page.evaluate(() => window.finishGroup())
  await el('#ratio').getByText('已用 123.0%').waitFor()
  assert.equal(await el('#balanceLabel').innerText(),'已超额')
  assert.equal(await el('#left').innerText(),'$23.00')
  await page.evaluate(() => window.actionError='invalid')
  await el('#groups').selectOption('pro')
  await el('#badge').getByText('未完成').waitFor()
  assert.equal(await el('#groups').inputValue(),'other')
  assert.equal(await el('#left').innerText(),'$23.00')
  await page.evaluate(() => window.actionError=null)
  await el('#groups').selectOption('unlimited')
  await el('#quotaLabel').getByText('不限额').waitFor()
  assert.ok(await el('#meter').isHidden())
  assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await el('#groups').selectOption('other')
  await el('#quotaLabel').getByText('周额度').waitFor()
  assert.equal(await el('#ratio').innerText(),'已用 123.0%')
  assert.ok(await el('#meterPace').isHidden())
  assert.ok(await el('#paceRow').isHidden())
  await page.setViewportSize({width:720,height:800})
  await refreshWith({staleRate:true,staleQuota:true})
  assert.equal(await el('#rateState').innerText(),'旧数据')
  assert.equal(await el('#quotaState').innerText(),'旧数据')
  assert.equal(await el('.usageState:visible').count(),0)
  await refreshWith({stale:true,staleRate:false,staleQuota:false})
  assert.equal(await el('.usageState:visible').count(),1)
  assert.equal(await el('.spend .usageState').innerText(),'旧数据')
  assert.match(await el('footer').getAttribute('title'),/用量 10:31:\d+ · 旧数据/)
  assert.ok(await el('#rateState').isHidden())
  assert.ok(await el('#quotaState').isHidden())
  assert.equal(await el('footer').innerText(),'刚刚更新 · 含旧数据')
  assert.equal(await el('footer').getAttribute('data-detail'),'true')
  assert.ok(await page.evaluate(() => calls.some(c => c.arguments.force)))
  await page.evaluate(() => { window.stale=false; window.holdRead=true })
  await page.clock.fastForward(14*60*60*1000)
  await page.waitForFunction(() => !!window.finishRead)
  assert.deepEqual(await el('#stats dd').allTextContents(),['--','--','--','--'])
  assert.equal(await frame.title(),'今日用量')
  await page.clock.fastForward(31000)
  await el('#badge').getByText('未更新').waitFor()
  assert.ok(await el('#refresh').isEnabled())
  await page.evaluate(() => { window.finishRead=null; window.holdRead=false })
  await el('#refresh').click()
  await el('#badge').getByText('已同步').waitFor()
  assert.equal(await el('#cost').innerText(),'$32.68')
  await page.setViewportSize({width:375,height:620})
  const readsBeforeSettings = await reads()
  await el('#settings').click()
  assert.ok(await el('#accountMenu').isVisible())
  await page.keyboard.press('Escape')
  await el('#accountMenu').waitFor({state:'hidden'})
  assert.ok(await el('#settings').evaluate(b => document.activeElement === b))
  await el('#settings').click()
  await el('#menuManageAccount').click()
  assert.ok(await el('dialog:modal').isVisible())
  assert.equal(await el('#accountName').innerText(),'demo')
  assert.equal(await el('#accountSource').innerText(),'Codex Proxy RS')
  assert.equal(await el('#accountAddress').innerText(),'https://test.invalid')
  assert.match(await el('#manageLogin').innerText(),/忘记密码/)
  assert.equal(await el('#logout').innerText(),'退出登录')
  assert.ok(await el('#savedAccountsSection').isHidden())
  assert.ok(await el('#logoutAll').isHidden())
  assert.ok(await el('#logout').evaluate(b => b.getBoundingClientRect().bottom <= innerHeight))
  await page.screenshot({path:'artifacts/settings.png'})
  await el('#copyAccount').click()
  assert.equal(await frame.evaluate(() => window.copied),'demo')
  await page.clock.fastForward(61000)
  assert.equal(await reads(),readsBeforeSettings)
  await page.keyboard.press('Escape')
  await el('dialog').waitFor({state:'hidden'})
  assert.ok(await el('#settings').evaluate(b => document.activeElement === b))
  await page.clock.fastForward(61000)
  await page.waitForFunction(n => calls.filter(c => c.name === 'read_monitor').length === n+1, readsBeforeSettings)
  await el('#settings').click()
  await el('#menuManageAccount').click()
  await page.mouse.click(4,4)
  await el('dialog').waitFor({state:'hidden'})
  await el('#settings').click()
  await el('#menuAddAccount').click()
  assert.equal(await el('#address').inputValue(),'https://test.invalid')
  assert.equal(await el('#username').inputValue(),'')
  assert.equal(await el('#autoLogin').isChecked(),false)
  assert.ok(await el('#backSettings').isVisible())
  await page.screenshot({path:'artifacts/switch-account.png'})
  await el('#backSettings').click()
  assert.ok(await el('#accountSummary').isVisible())
  await el('#manageLogin').click()
  await el('dialog').waitFor({state:'hidden'})
  assert.equal(await page.evaluate(() => window.accounts[0].autoLogin),false)
  await el('#settings').click()
  await el('#menuManageAccount').click()
  await el('#manageLogin').click()
  await el('dialog').waitFor({state:'hidden'})
  assert.equal(await page.evaluate(() => window.accounts[0].autoLogin),true)
  await el('#settings').click()
  await el('#menuManageAccount').click()
  await el('#switchAccount').click()
  await el('#username').fill('another')
  await page.evaluate(() => window.actionError='cancelled')
  await el('#login').click()
  await el('dialog').getByText('已取消登录。').waitFor()
  await el('#closeSettings').click()
  await el('#settings').click()
  await el('#menuManageAccount').click()
  assert.equal(await el('#accountName').innerText(),'demo')
  await page.evaluate(() => { window.actionError=null; window.accountCosts={ demo:32.68, another:88.5 } })
  await el('#switchAccount').click()
  await el('#username').fill('another')
  await el('#login').click()
  await el('dialog').waitFor({state:'hidden'})
  assert.equal(await el('#cost').innerText(),'$88.50')
  // Quick-switch popover shows both saved accounts and switches without opening dialog.
  await el('#settings').click()
  assert.ok(await el('#accountMenu').isVisible())
  assert.equal(await el('#accountMenu .menu-account').count(),2)
  assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.screenshot({path:'artifacts/account-menu.png'})
  await el('#accountMenu .menu-account', { hasText:'demo' }).click()
  await el('#accountMenu').waitFor({state:'hidden'})
  await el('#cost').getByText('$32.68').waitFor()
  assert.ok(await page.evaluate(() => calls.some(c => c.name === 'switch_account')))
  // Global linked switch from another panel updates this panel on refresh.
  await page.evaluate(() => { window.activeId = window.accounts.find(a => a.username === 'another').id })
  await el('#refresh').click()
  await el('#cost').getByText('$88.50').waitFor()
  // Expired active account still allows quick-switching to other saved accounts.
  await page.evaluate(() => { window.expired = 'another' })
  await el('#refresh').click()
  await el('#clearAccount').waitFor()
  assert.equal(await el('form h2').innerText(),'重新登录')
  assert.equal(await el('#clearAccount').innerText(),'移除此账号')
  assert.ok(await el('#settings').isVisible())
  await el('#settings').click()
  await el('#accountMenu .menu-account', { hasText:'demo' }).click()
  await el('#stats').waitFor()
  assert.equal(await el('#cost').innerText(),'$32.68')
  await page.evaluate(() => { window.expired = false })
  // Settings dialog lists saved accounts and fits compact 260x360 viewport.
  await el('#settings').click()
  await el('#menuManageAccount').click()
  assert.equal(await el('#accountName').innerText(),'demo')
  assert.ok(await el('#savedAccountsSection').isVisible())
  assert.equal(await el('#savedAccountList .saved-row').count(),2)
  assert.equal(await el('#logout').innerText(),'退出当前账号')
  assert.ok(await el('#logoutAll').isVisible())
  const dialogBox = await el('dialog').boundingBox()
  const logoutAllBox = await el('#logoutAll').boundingBox()
  assert.ok(logoutAllBox.y + logoutAllBox.height <= dialogBox.y + dialogBox.height,'logoutAll visible without clipping')
  await page.setViewportSize({width:260,height:360})
  assert.ok(await el('dialog').evaluate(d => d.scrollWidth <= d.clientWidth && d.offsetHeight <= innerHeight))
  await el('#logout').click()
  await el('#cancelLogout').click()
  assert.ok(await el('#accountSummary').isVisible())
  assert.ok(await page.evaluate(() => !calls.some(c => c.name === 'disconnect_account' && !c.arguments.forgetOnly)))
  await el('#logout').click()
  await page.evaluate(() => window.actionError='storage')
  await el('#confirmLogout').click()
  await el('#dialogMessage').getByText(/读写凭据/).waitFor()
  assert.ok(await el('#stats').isVisible())
  await page.evaluate(() => window.actionError=null)
  // Removing current account automatically switches to the remaining saved account ('another').
  await el('#confirmLogout').click()
  await el('dialog').waitFor({state:'hidden'})
  assert.ok(await el('#stats').isVisible())
  assert.equal(await el('#cost').innerText(),'$88.50')
  // Removing the last account returns to the signed-out login form.
  await el('#settings').click()
  await el('#menuManageAccount').click()
  assert.equal(await el('#accountName').innerText(),'another')
  assert.equal(await el('#logout').innerText(),'退出登录')
  await el('#logout').click()
  await el('#confirmLogout').click()
  await el('#stats').waitFor({state:'hidden'})
  assert.ok(await el('dialog').isHidden())
  assert.ok(await el('main > form').isVisible())
  assert.equal(await el('#username').inputValue(),'')
  assert.equal(await el('#address').inputValue(),'')
  assert.equal(await el('#autoLogin').isChecked(),false)
  assert.equal(await frame.title(),'今日用量')
  await page.evaluate(() => { window.accountCosts=null; window.expired=true })
  await el('#address').fill('https://test.invalid')
  await el('#username').fill('demo')
  await el('#login').click()
  await el('#clearAccount').waitFor()
  assert.equal(await el('form h2').innerText(),'重新登录')
  await el('#clearAccount').click()
  await el('#cancelLogout').click()
  assert.equal(await el('#username').inputValue(),'demo')
  await el('#clearAccount').click()
  await el('#confirmLogout').click()
  await el('#badge').getByText('未登录').waitFor()
  assert.ok(await el('#clearAccount').isHidden())
  await frame.evaluate(() => {
    localStorage.setItem('usage-monitor.palette','jade')
    localStorage.setItem('usage-monitor.theme','unknown')
    localStorage.setItem('usage-monitor.glass','unknown')
  })
  await frame.goto('https://test.invalid/ui')
  await el('form').waitFor()
  assert.equal(await el('#themes :checked').inputValue(),'auto')
  assert.equal(await el('#palettes :checked').inputValue(),'sea')
  assert.equal(await accent(),colors.get('sea'))
  assert.equal(await el('#glass').getAttribute('aria-checked'),'true')
  await page.evaluate(() => {
    window.expired = false
    const bucket = new Date(Date.now()-900000).toISOString()
    window.insights = {
      cost:{totalTokens:146842963,inputTokens:146436210,outputTokens:406753,cachedTokens:143179161,
        cacheSavings:1609.362604,noCacheCost:1756.9916198,tierPremium:48.9836196,
        points:[{bucket,totalTokens:2656284,inputTokens:2649505,cachedTokens:2587222,estimatedCost:1.7528472}]},
      health:{totalRequests:1650,successRequests:1643,successRate:1,completionRate:1643/1650,points:[{bucket,totalRequests:28}]},
      performance:{performance:{latencyP95Ms:20742.9}},
      lastHour:{lastHour:{totalTokens:1234567,actualCost:2,requests:12}},
      model:{items:[{name:'<i>model</i>',requestShare:1,estimatedCost:123.4321,totalTokens:123}]}
    }
  })
  await el('#address').fill('https://test.invalid')
  await el('#username').fill('insights')
  await el('#login').click()
  await el('.chart').waitFor()
  assert.equal(await el('#requests').innerText(),'1,643')
  assert.equal(await el('#requestLabel').innerText(),'成功请求')
  await el('#tokens').click()
  assert.equal(await frame.evaluate(()=>window.copied),'146842963')
  assert.equal(await page.evaluate(()=>calls.filter(c=>c.arguments.detail).length),0)
  await el('.chart').press('ArrowRight')
  assert.match(await el('.tip').innerText(),/2,656,284/)
  assert.match(await el('.tip').innerText(),/28/)
  await el('.load-detail').click()
  await el('.insight').getByText('1,234,567').waitFor()
  const tab = name => el('.choices').getByRole('button',{name}).click()
  await tab('用量')
  assert.match(await el('.insight').innerText(),/3,257,049/)
  await tab('成本')
  assert.match(await el('.insight').innerText(),/1,609.36/)
  await el('#privacy').click()
  assert.doesNotMatch(await el('#analysis').evaluate(n=>n.outerHTML),/1,609|1,756|48.98/)
  await tab('健康')
  await el('.insight').getByText('20.74 秒').waitFor()
  await tab('热点')
  await el('.insight').getByText('<i>model</i>').waitFor()
  assert.doesNotMatch(await el('.insight').evaluate(n=>n.outerHTML),/123.4321|<i>model/)
  await el('#privacy').click()
  assert.match(await el('.insight').innerText(),/123.4321/)
  await tab('趋势')
  for (const width of [320,392,984]) {
    await page.setViewportSize({width,height:900})
    assert.ok(await frame.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  }
  await el('#analysis summary').click()
  await frame.waitForFunction(()=>localStorage.getItem('usage-monitor.analysis-open')==='false')
  await frame.goto('https://test.invalid/ui')
  await el('#analysis').waitFor()
  assert.equal(await el('#analysis').evaluate(n=>n.open),false)
  await el('#analysis summary').click()
  await el('.chart').waitFor()
  await page.evaluate(()=>{window.accounts=[];window.activeId='';delete window.insights})
  await page.addInitScript(() => {
    if (window.top !== window) Object.defineProperty(window,'localStorage',{
      get() { throw new DOMException('Storage disabled','SecurityError') }
    })
  })
  await frame.goto('https://test.invalid/ui')
  await el('form').waitFor()
  await chooseTheme('dark')
  assert.equal(await frame.evaluate(() => document.documentElement.style.colorScheme),'dark')
  await chooseTheme('auto')
  await el('#palette').click()
  assert.equal(await el('#palettes :checked').inputValue(),'sea')
  await el('#glass').click()
  assert.ok(await el('.waves').isHidden())
  await el('#glass').click()
  assert.ok(await el('.waves').isVisible())
  await el('label[data-palette="dusk"]').click()
  await frame.waitForFunction(color => getComputedStyle(document.querySelector('#login')).backgroundColor === color, lightDusk)
  await el('#address').fill('https://test.invalid')
  await el('#username').fill('demo')
  await page.evaluate(() => window.expired=false)
  await el('#login').click()
  await el('#stats').waitFor()
  await el('#privacy').click()
  await checkMasked()
  assert.deepEqual(errors,[])
  console.log('Mock MCP Apps bridge passed: loading, partial results, sign in, multi-account quick switch, global sync, titles, layouts, palettes, storage fallback, privacy, copy, groups, quotas, stale refresh, logout')
} finally { await browser.close() }
