import { App } from '@modelcontextprotocol/ext-apps'
import { version } from '../../package.json'
import { limiting, midnight, quotaPace, shanghaiDay, type PaceMode, type Problem, type QuotaPace, type QuotaWindow, type Snapshot } from '../core'
import type { AccountSummary, PanelState } from '../panel'
import { setupAnalysis } from './analysis'

const app = new App({ name: 'usage-monitor', version })
const byId = (id: string) => document.getElementById(id)!
const header = document.querySelector('header')!
const badge = byId('badge')
const form = document.querySelector('form')!
const dialog = document.querySelector('dialog')!
const footer = document.querySelector('footer')!
const footerWrap = byId('footerWrap')
const footerText = byId('footerText')
const select = (id: string) => byId(id) as HTMLSelectElement
const input = (id: string) => byId(id) as HTMLInputElement
const groups = select('groups')
const quota = document.querySelector<HTMLElement>('.quota')!
const errors: Record<Problem, string> = {
  offline: '暂时无法连接服务，请检查网络和服务地址。',
  invalid: '服务返回的数据不完整，请检查地址和接口版本。',
  forbidden: '账号没有访问权限，请检查分组或账号权限。',
  busy: '请求过于频繁，稍后会自动重试。',
  expired: '登录失败或会话已过期，请重新登录。',
  address: '请填写 HTTPS 服务根地址，不要包含 /api/v1、查询参数或凭据。',
  cancelled: '已取消登录。',
  storage: '无法打开本机密码框或读写凭据，请检查本机用户权限。'
}
const retryableProblems = new Set<Problem>(['offline', 'busy', 'invalid'])
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })
const exactMoney = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const periods = { daily:'日额度', weekly:'周额度', monthly:'月额度', total:'总额度' }
const privacy = byId('privacy')
const analysis = setupAnalysis(async detail => {
  const result = await app.callServerTool({ name:'read_monitor', arguments:{ detail } }, { timeout:30000 })
  return result._meta?.detail
})
const privacyKey = 'usage-monitor.hide-amounts'
const paceModeBtn = byId('paceMode') as HTMLButtonElement
const paceModeKey = 'usage-monitor.pace-mode'
let paceMode: PaceMode = 'realtime'
function percent(v: number, digits = 1) {
  const rounded = (v * 100).toFixed(digits)
  if (v > 0 && Number(rounded) === 0) return '<' + (10 ** -digits) + '%'
  if (v !== 1 && Number(rounded) === 100) {
    const precise = (v * 100).toFixed(2)
    return precise === '100.00' ? (v < 1 ? '<100%' : '>100%') : precise + '%'
  }
  return rounded + '%'
}
const time = (v: number | null) => v === null ? '--' :
  new Date(v).toLocaleTimeString('zh-CN', { timeZone:'Asia/Shanghai', hour12:false })
function age(at: number) {
  const minutes = Math.floor((Date.now() - at) / 60000)
  return minutes < 1 ? '刚刚' : minutes < 60 ? minutes + ' 分钟前' : Math.floor(minutes / 60) + ' 小时前'
}
function shanghaiParts(ms: number) {
  const d = new Date(ms + 28800000)
  return {
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: String(d.getUTCHours()).padStart(2, '0'),
    minute: String(d.getUTCMinutes()).padStart(2, '0')
  }
}
function paceLabel(pace: QuotaPace, compact = false) {
  if (pace.mode === 'day' && pace.elapsedDays != null && pace.totalDays != null) {
    return compact ? `${pace.elapsedDays}/${pace.totalDays}天` : `第 ${pace.elapsedDays}/${pace.totalDays} 天`
  }
  return (compact ? '已过' : '周期已过 ') + percent(pace.elapsedRatio)
}
function formatForecast(w: QuotaWindow, pace: QuotaPace, ratio: number, now: number) {
  const forecast = pace.forecast
  if (!forecast) return null
  const paceSummary = pace.mode === 'day' && pace.elapsedDays != null && pace.totalDays != null
    ? `第 ${pace.elapsedDays}/${pace.totalDays} 天（${percent(pace.elapsedRatio)}），已用 ${percent(ratio)}`
    : `周期已过 ${percent(pace.elapsedRatio)}，已用 ${percent(ratio)}`
  const rateLabel = pace.mode === 'day' ? '按本周期日均消耗估算' : '按本周期平均消耗速率估算'
  if (forecast.kind === 'sufficient') {
    return {
      text: '本周期够用',
      tone: 'safe' as const,
      title: `${rateLabel}，重置前不会用完（${paceSummary}）`
    }
  }
  const p = shanghaiParts(forecast.at)
  if (pace.mode === 'day') {
    return {
      text: `预计 ${p.month}/${p.day} 用完`,
      tone: (ratio >= .95 ? 'red' : 'orange') as 'red' | 'orange',
      title: `${rateLabel}，预计 ${p.month}/${p.day} 用完（北京时间 · ${paceSummary}）`
    }
  }
  const sameDay = shanghaiDay(forecast.at) === shanghaiDay(now)
  const text = w.period === 'daily'
    ? (sameDay ? `预计 ${p.hour}:${p.minute} 用完` : `预计 ${p.month}/${p.day} ${p.hour}:${p.minute} 用完`)
    : (sameDay ? `预计今日 ${p.hour}:${p.minute} 用完` : `预计 ${p.month}/${p.day} 用完`)
  return {
    text,
    tone: (ratio >= .95 ? 'red' : 'orange') as 'red' | 'orange',
    title: `${rateLabel}，预计 ${p.month}/${p.day} ${p.hour}:${p.minute} 用完（北京时间 · ${paceSummary}）`
  }
}
function resetTime(node: HTMLElement, w?: QuotaWindow) {
  node.textContent = node.title = ''
  if (!w?.resetsAt) return
  const reset = new Date(w.resetsAt)
  const mins = Math.ceil((+reset - Date.now()) / 60000)
  const days = Math.floor(mins / 1440)
  const hours = Math.floor((mins % 1440) / 60)
  const remMins = mins % 60
  node.textContent = mins <= 0 ? '已到重置时间'
    : days ? days + '天' + (hours ? hours + '小时' : '') + '后重置'
    : (hours ? hours + '小时' : '') + (remMins ? remMins + '分' : '') + '后重置'
  node.title = reset.toLocaleString('zh-CN', { timeZone:'Asia/Shanghai',
    month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' }) + ' 重置（北京时间）'
}
function metric(id: string, value: number | null | undefined, format: (v: number) => string, loading: boolean, textId = id) {
  const node = byId(id)
  const textNode = byId(textId)
  node.classList.toggle('loading', loading && value == null)
  const formatted = value == null ? '--' : format(value)
  textNode.textContent = formatted
  node.title = value == null ? (loading ? '加载中' : '暂不可用') : formatted
}
function warning(text = '', retryable = false) {
  byId('errorText').textContent = text
  byId('error').hidden = !text
  byId('retry').hidden = !text || !retryable
  byId('badge').dataset.alert = String(!!text)
}
const quotaTone = (ratio: number) => ratio >= .95 ? 'red' : ratio >= .8 ? 'orange' : 'accent'
const accountWrap = byId('accountWrap')
const settingsBtn = byId('settings')
const accountMenu = byId('accountMenu')
function setBadge(text: string, state: '' | 'idle' = '', active = false) {
  badge.dataset.state = state
  badge.dataset.busy = String(active)
  badge.textContent = text
  badge.title = text
}
badge.title = badge.textContent!
function setFooter(text: string, tip = '', detail = false) {
  footerText.textContent = text
  footer.title = tip
  footer.dataset.detail = String(detail && !!text)
  if (tip && text) {
    footerWrap.dataset.tip = tip
    footerWrap.tabIndex = 0
  } else {
    delete footerWrap.dataset.tip
    footerWrap.removeAttribute('tabindex')
  }
}
function accountHost(address: string) {
  try { return new URL(address).host }
  catch { return address }
}
function savedAccounts(state?: PanelState): AccountSummary[] {
  if (state?.accounts?.length) return state.accounts
  return state?.account ? [state.account] : []
}
function closeAccountMenu(returnFocus = false) {
  if (accountMenu.hidden) return
  accountMenu.hidden = true
  settingsBtn.setAttribute('aria-expanded', 'false')
  if (returnFocus && !accountWrap.hidden) settingsBtn.focus()
  schedule()
}
function openAccountMenu() {
  if (accountWrap.hidden || busy) return
  closePickers()
  accountMenu.hidden = false
  settingsBtn.setAttribute('aria-expanded', 'true')
  const focusTarget = accountMenu.querySelector<HTMLButtonElement>('.menu-account[aria-checked="true"], button')
  focusTarget?.focus()
  schedule()
}
function syncAccountHeader(state?: PanelState) {
  const active = state?.account
  const accounts = savedAccounts(state)
  accountWrap.hidden = !active
  if (!active) closeAccountMenu()
  byId('headerAccount').textContent = active?.username ?? ''
  settingsBtn.title = active
    ? (accounts.length > 1 ? `切换账号 · ${active.username}（共 ${accounts.length} 个）` : `账号与切换 · ${active.username}`)
    : '账号与切换'
  byId('accountMenuList').replaceChildren(...accounts.map(acc => {
    const item = document.createElement('button')
    item.type = 'button'
    item.className = 'menu-account'
    item.setAttribute('role', 'menuitemradio')
    item.setAttribute('aria-checked', String(acc.id === active?.id))
    item.dataset.accountId = acc.id
    item.title = acc.username + ' · ' + acc.address
    const text = document.createElement('span')
    text.className = 'menu-account-text'
    const name = document.createElement('span')
    name.className = 'menu-account-name'
    name.textContent = acc.username
    const host = document.createElement('span')
    host.className = 'menu-account-host'
    host.textContent = accountHost(acc.address)
    text.append(name, host)
    item.append(text)
    item.onclick = () => {
      closeAccountMenu()
      if (acc.id !== current?.account?.id) void run('switch_account', { id: acc.id })
    }
    return item
  }))
}
function drawAmounts({ usage, quotas, pending = [] }: Snapshot, selected?: string) {
  const hidden = privacy.getAttribute('aria-pressed') === 'true'
  const u = usage.data
  const unit = !u || u.currency === 'USD' ? '$' : u.currency + ' '
  function money(n: number) {
    if (hidden) return unit + '••.••'
    if (n > 0 && Number(n.toPrecision(10)) < .01) return '<' + unit + '0.01'
    return unit + (n >= 10000 ? compact.format(n) : exactMoney.format(n))
  }
  metric('cost', u?.actualCost, money, pending.includes('usage'))
  if (!hidden && u?.actualCost != null) byId('cost').title = unit + u.actualCost
  const group = quotas.data?.find(q => q.id === selected) ?? quotas.data?.[0]
  const switching = !!group && groups.value !== group.id
  quota.setAttribute('aria-busy', String(switching || (!quotas.data && pending.includes('quotas'))))
  const w = switching ? undefined : limiting(group)
  const ratio = w ? w.used / w.limit : 0
  const color = quotaTone(ratio)
  const hint = ratio >= 1 ? '' : ratio >= .95 ? ' · 余额不足' : ratio >= .8 ? ' · 即将用尽' : ''
  byId('quotaLabel').textContent = switching ? '正在切换分组…' : w ? periods[w.period] + hint
    : group ? '不限额' : quotas.data ? '暂无可用分组' : pending.includes('quotas') ? '正在读取额度…' : '额度暂不可用'
  byId('stats').style.setProperty('--gauge', 'var(--' + color + ')')
  byId('quotaValues').hidden = !w
  const balanceLabel = (item: QuotaWindow) => item.used > item.limit ? '已超额' : item.used === item.limit ? '已用尽' : '剩余'
  const balance = (item: QuotaWindow) => money(Math.abs(item.limit - item.used))
  byId('balanceLabel').textContent = w ? balanceLabel(w) : ''
  byId('left').textContent = w ? balance(w) : ''
  byId('ratio').textContent = w ? '已用 ' + percent(ratio) : ''
  const now = Date.now()
  const quotaRef = quotas.at != null && quotas.at <= now ? quotas.at : now
  const pace = w ? quotaPace(w, quotaRef, now, paceMode) : null
  const forecastInfo = w && pace ? formatForecast(w, pace, ratio, now) : null
  const meter = byId('meter')
  meter.style.setProperty('--meter-tint', color === 'accent' ? 'var(--glow)' : 'var(--sun)')
  meter.style.setProperty('--percent', Math.min(100, ratio * 100) + '%')
  meter.setAttribute('aria-valuenow', String(Math.min(100, ratio * 100)))
  const elapsedText = pace ? paceLabel(pace) : ''
  const elapsedDetail = pace
    ? (pace.mode === 'day' ? `${elapsedText}（${percent(pace.elapsedRatio)}）` : elapsedText)
    : ''
  meter.setAttribute('aria-valuetext', w ? byId('ratio').textContent! + (elapsedDetail ? '，' + elapsedDetail : '') : '')
  meter.title = w ? byId('ratio').textContent! + (elapsedDetail ? ' · ' + elapsedDetail : '') : ''
  const meterPace = byId('meterPace')
  meterPace.hidden = !pace
  if (pace) meterPace.style.setProperty('--elapsed', (pace.elapsedRatio * 100).toFixed(3) + '%')
  byId('spent').textContent = w ? '已用 ' + money(w.used) + ' / ' + money(w.limit) : ''
  byId('spent').title = w && !hidden ? unit + w.used + ' / ' + unit + w.limit : ''
  resetTime(byId('reset'), w)
  const paceRow = byId('paceRow')
  paceRow.hidden = !pace
  const forecastNode = byId('forecast')
  forecastNode.textContent = forecastInfo?.text ?? ''
  forecastNode.title = forecastInfo?.title ?? ''
  if (forecastInfo) forecastNode.dataset.tone = forecastInfo.tone
  else delete forecastNode.dataset.tone
  const paceLegend = byId('paceLegend')
  paceLegend.textContent = elapsedText
  const canTogglePace = !!pace && !!w && w.period !== 'daily'
  paceModeBtn.disabled = !canTogglePace
  paceModeBtn.dataset.mode = pace?.mode ?? 'realtime'
  const nextPaceLabel = pace?.mode === 'day' ? '实时' : '按天'
  paceModeBtn.title = !pace ? ''
    : canTogglePace ? `时间标记按${pace.mode === 'day' ? '天' : '实时'}计算（${elapsedDetail}），点击切换为按${nextPaceLabel}`
    : `时间标记表示本周期已过时间比例（${elapsedDetail}）`
  paceModeBtn.setAttribute('aria-label', paceModeBtn.title)
  const others = w && group ? group.windows.filter(item => item !== w) : []
  const details = byId('otherPeriods') as HTMLDetailsElement
  details.hidden = !others.length
  if (details.hidden) details.open = false
  const preview = byId('otherPreview')
  if (others.length) {
    preview.textContent = others.map(item => periods[item.period] + ' ' + percent(item.used / item.limit)).join(' · ')
    const worst = Math.max(...others.map(item => item.used / item.limit))
    if (worst >= .8) preview.dataset.tone = worst >= .95 ? 'red' : 'orange'
    else delete preview.dataset.tone
    preview.title = worst >= .95 ? '含余额不足周期' : worst >= .8 ? '含即将用尽周期' : ''
  } else {
    preview.textContent = ''
    preview.title = ''
    delete preview.dataset.tone
  }
  byId('periodList').replaceChildren(...others.map(item => {
    const r = item.used / item.limit
    const tone = quotaTone(r)
    const itemPace = quotaPace(item, quotaRef, now, paceMode)
    const itemForecast = itemPace ? formatForecast(item, itemPace, r, now) : null
    const wrap = document.createElement('div')
    wrap.className = 'period-item'
    wrap.style.setProperty('--item-gauge', 'var(--' + tone + ')')
    wrap.style.setProperty('--meter-tint', tone === 'accent' ? 'var(--glow)' : 'var(--sun)')
    wrap.style.setProperty('--item-percent', Math.min(100, r * 100) + '%')
    const row = document.createElement('div')
    row.className = 'line note'
    const info = document.createElement('span')
    info.append(periods[item.period] + ' · ' + balanceLabel(item) + ' ' + balance(item) + ' · ')
    const pct = document.createElement('span')
    pct.className = 'period-pct'
    if (tone !== 'accent') {
      pct.dataset.tone = tone
      pct.title = tone === 'red' ? '余额不足' : '即将用尽'
    }
    pct.textContent = '已用 ' + percent(r)
    info.append(pct)
    const meta = document.createElement('span')
    meta.className = 'period-meta'
    const metaMain = document.createElement('span')
    metaMain.className = 'period-meta-main'
    if (itemForecast) {
      const fc = document.createElement('span')
      fc.className = 'forecast'
      fc.dataset.tone = itemForecast.tone
      fc.textContent = itemForecast.text
      fc.title = itemForecast.title
      metaMain.append(fc)
    }
    const reset = document.createElement('span')
    resetTime(reset, item)
    if (reset.textContent) {
      if (itemForecast) {
        const sep = document.createElement('span')
        sep.className = 'meta-sep'
        sep.setAttribute('aria-hidden', 'true')
        sep.textContent = '·'
        metaMain.append(sep)
      }
      metaMain.append(reset)
    }
    if (metaMain.childNodes.length) meta.append(metaMain)
    if (itemPace && item.period !== 'daily') {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'pace-legend period-pace-btn'
      btn.dataset.mode = itemPace.mode
      const itemDetail = itemPace.mode === 'day'
        ? `${paceLabel(itemPace)}（${percent(itemPace.elapsedRatio)}）`
        : paceLabel(itemPace)
      const nextLabel = itemPace.mode === 'day' ? '实时' : '按天'
      btn.title = `时间标记按${itemPace.mode === 'day' ? '天' : '实时'}计算（${itemDetail}），点击切换为按${nextLabel}`
      btn.setAttribute('aria-label', btn.title)
      const txt = document.createElement('span')
      txt.textContent = paceLabel(itemPace, true)
      const swap = paceModeBtn.querySelector('.pace-swap')!.cloneNode(true)
      btn.append(txt, swap)
      btn.onclick = togglePaceMode
      meta.append(btn)
    }
    if (meta.childNodes.length) row.append(info, meta)
    else row.append(info)
    const bar = document.createElement('div')
    bar.className = 'mini-meter'
    bar.setAttribute('aria-hidden', 'true')
    const track = document.createElement('span')
    track.className = 'meter-track'
    track.append(document.createElement('i'))
    bar.append(track)
    if (itemPace) {
      const mark = document.createElement('span')
      mark.className = 'meter-pace'
      mark.style.setProperty('--elapsed', (itemPace.elapsedRatio * 100).toFixed(3) + '%')
      bar.append(mark)
      const barDetail = itemPace.mode === 'day'
        ? `${paceLabel(itemPace)}（${percent(itemPace.elapsedRatio)}）`
        : paceLabel(itemPace)
      bar.title = `已用 ${percent(r)} · ${barDetail}`
    }
    wrap.append(row, bar)
    return wrap
  }))
  const alert = byId('badge').dataset.alert === 'true'
  document.title = (alert ? '待更新 · ' : '') + (u?.actualCost != null && !hidden ? money(u.actualCost) : '今日用量') +
    (w ? ' · ' + percent(ratio, 0) : '')
}
function draw(snapshot: Snapshot, selected?: string) {
  const { usage, quotas, rate, pending = [] } = snapshot
  const u = usage.data
  const tokenCopy = byId('tokenCopy')
  tokenCopy.textContent = ''
  delete tokenCopy.dataset.mode
  const tokens = byId('tokens') as HTMLButtonElement
  delete tokens.dataset.copied
  metric('tokens', u?.totalTokens, v => (u?.approximateTokens ? '≈' : '') + compact.format(v), pending.includes('usage'), 'tokenValue')
  tokens.disabled = u?.totalTokens == null || !!u.approximateTokens
  if (u?.totalTokens != null) tokens.title = u.approximateTokens ? '仅有近似值，无法复制精确用量' : '点击复制 ' + u.totalTokens.toLocaleString('en-US') + ' 个 Token'
  tokens.setAttribute('aria-label', tokens.title)
  const health = snapshot.health?.data
  const requests = health?.successRequests ?? health?.totalRequests ?? u?.requests
  const approximate = health ? health.approximateRequests : u?.approximateRequests
  byId('requestLabel').textContent = health?.successRequests == null ? '请求次数' : '成功请求'
  metric('requests', requests, v => (approximate ? '≈' : '') + (v < 10000 ? v.toLocaleString('en-US') : compact.format(v)), pending.includes(snapshot.health ? 'health' : 'usage'))
  if (health?.successRequests != null) byId('requests').title = '成功 ' + health.successRequests.toLocaleString('en-US') + ' / 全部 ' + health.totalRequests.toLocaleString('en-US')
  metric('cache', rate ? rate.data : u?.cacheRate, percent, pending.includes(rate ? 'rate' : 'usage'))
  const all = quotas.data ?? []
  groups.replaceChildren(...all.map(q => new Option(q.name, q.id)))
  if (selected && all.some(q => q.id === selected)) groups.value = selected
  groups.disabled = busy || all.length < 2
  groups.hidden = !all.length
  groups.title = groups.selectedOptions[0]?.text ?? ''
  const problem = usage.error ?? quotas.error ?? rate?.error ?? snapshot.health?.error ?? u?.costError
  const latestAt = Math.max(usage.at ?? 0, quotas.at ?? 0, rate?.at ?? 0, snapshot.health?.at ?? 0) || null
  const times: string[] = []
  let hasStale = false
  let hasMissing = false
  byId('healthState').textContent = ''
  if (u?.costError) times.push('消费不可用')
  for (const [label, key] of [['用量','usage'],['缓存率','rate'],['请求','health'],['额度','quotas']] as const) {
    const reading = snapshot[key]
    if (!reading) continue
    const updating = pending.includes(key)
    const status = updating ? '更新中' : reading.error ? (reading.at == null ? '不可用' : '旧数据') : ''
    if (status === '旧数据') hasStale = true
    if (status === '不可用') hasMissing = true
    times.push(label + ' ' + time(reading.at) + (status ? ' · ' + status : ''))
    const markers = key === 'usage' ? '.usageState' : key === 'rate' ? '#rateState' : key === 'health' ? '#healthState' : '#quotaState'
    for (const marker of document.querySelectorAll<HTMLElement>(markers)) {
      marker.textContent = updating ? '' : status
      marker.title = label + ' ' + time(reading.at) + '（北京时间）'
    }
  }
  const detailTip = times.join(' · ') + '（北京时间）'
  const footerLabel = latestAt == null ? (pending.length ? '' : '未获取到数据')
    : pending.length ? age(latestAt) + '更新 · 更新中'
    : hasStale ? age(latestAt) + '更新 · 含旧数据'
    : hasMissing || problem ? age(latestAt) + '更新 · 部分不可用'
    : age(latestAt) + '更新'
  setFooter(footerLabel, detailTip, !!(latestAt != null && (pending.length || problem)))
  warning(problem ? errors[problem] : '', !!problem && retryableProblems.has(problem))
  drawAmounts(snapshot, selected)
  analysis.update(snapshot, current?.account?.id, privacy.getAttribute('aria-pressed') === 'true')
  const allUnavailable = !!problem && !u && !health && !quotas.data && (!rate || rate.data == null)
  setBadge(
    pending.length ? '更新中'
      : allUnavailable ? '暂不可用'
      : problem ? '部分不可用'
      : !u ? '暂无数据'
      : '已同步',
    pending.length || (!problem && !u) ? 'idle' : '',
    pending.length > 0
  )
}
let busy = false
let timer: number | undefined
let current: PanelState | undefined
let logoutTarget: { mode: 'single', account: AccountSummary } | { mode: 'all' } = { mode: 'all' }
function clearPreviousDay() {
  if (!current?.snapshot) return
  const snapshot = current.snapshot
  const at = snapshot.usage.at ?? snapshot.quotas.at ?? snapshot.rate?.at ?? snapshot.health?.at
  if (at == null || at >= midnight(Date.now())) return
  const empty = { data:null, at:null, error:null }
  current.snapshot = { usage:{ ...empty }, rate:{ ...empty }, quotas:{ ...empty }, pending:['usage','rate','quotas'] }
  draw(current.snapshot)
}
function configure(state: PanelState, adding = false) {
  const { sources, account } = state
  if (adding) byId('switchForm').append(form)
  else dialog.before(form)
  form.hidden = false
  form.querySelector('h2')!.textContent = adding ? '添加账号' : account ? '重新登录' : '连接账号'
  select('provider').replaceChildren(...sources.map(p => new Option(p.name, p.id)))
  if (account) select('provider').value = account.provider
  select('provider').hidden = sources.length === 1
  byId('providerName').hidden = sources.length !== 1
  byId('providerName').textContent = sources[0]?.name ?? ''
  input('address').value = account?.address ?? ''
  input('username').value = adding ? '' : account?.username ?? ''
  input('autoLogin').checked = !adding && !!account?.autoLogin
  byId('backSettings').hidden = !adding
  byId('clearAccount').hidden = adding || !account
  byId('clearAccount').textContent = savedAccounts(state).length > 1 ? '移除此账号' : '退出登录'
}
function dialogMessage(text = '', alert = false) {
  const message = byId('dialogMessage')
  message.textContent = text
  message.hidden = !text
  message.dataset.alert = String(alert)
}
function renderSavedAccounts(accounts: AccountSummary[], activeId: string) {
  const section = byId('savedAccountsSection')
  section.hidden = accounts.length < 2
  if (section.hidden) return
  byId('savedCount').textContent = accounts.length + ' 个'
  byId('savedAccountList').replaceChildren(...accounts.map(acc => {
    const row = document.createElement('div')
    row.className = 'saved-row'
    const pick = document.createElement('button')
    pick.type = 'button'
    pick.className = 'saved-pick'
    pick.dataset.accountId = acc.id
    pick.title = acc.username + ' · ' + acc.address
    if (acc.id === activeId) pick.setAttribute('aria-current', 'true')
    const text = document.createElement('span')
    text.className = 'menu-account-text'
    const name = document.createElement('span')
    name.className = 'menu-account-name'
    name.textContent = acc.username
    const host = document.createElement('span')
    host.className = 'menu-account-host'
    host.textContent = accountHost(acc.address)
    text.append(name, host)
    pick.append(text)
    pick.onclick = () => {
      if (acc.id !== current?.account?.id) void run('switch_account', { id: acc.id })
    }
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'saved-remove'
    remove.setAttribute('aria-label', '移除账号 ' + acc.username)
    remove.title = '移除账号 ' + acc.username
    remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6"/></svg>'
    remove.onclick = () => showSettings('logoutPrompt', { mode: 'single', account: acc })
    row.append(pick, remove)
    return row
  }))
}
function showSettings(view: 'accountSummary' | 'switchForm' | 'logoutPrompt',
  target?: { mode: 'single', account: AccountSummary } | { mode: 'all' }) {
  if (!current?.account) return
  closeAccountMenu()
  closePickers()
  const { account, sources } = current
  const accounts = savedAccounts(current)
  dialogMessage()
  byId('accountSummary').hidden = view !== 'accountSummary'
  byId('switchForm').hidden = view !== 'switchForm'
  byId('logoutPrompt').hidden = view !== 'logoutPrompt'
  if (view === 'accountSummary') {
    byId('dialogTitle').textContent = '账号设置'
    byId('accountName').textContent = account.username
    byId('accountCopy').textContent = ''
    const signedIn = byId('signedIn')
    if (!current.snapshot && current.error) {
      signedIn.textContent = current.error === 'expired' ? '已过期' : '未连接'
      signedIn.dataset.state = 'expired'
    } else {
      signedIn.textContent = '已登录'
      delete signedIn.dataset.state
    }
    byId('accountSource').textContent = sources.find(p => p.id === account.provider)?.name ?? account.provider
    byId('accountAddress').textContent = account.address
    byId('manageLogin').textContent = account.autoLogin ? '已开启 · 忘记密码' : '记住密码并开启'
    renderSavedAccounts(accounts, account.id)
    byId('logout').textContent = accounts.length > 1 ? '退出当前账号' : '退出登录'
    byId('logoutAll').hidden = accounts.length < 2
  } else if (view === 'switchForm') {
    byId('dialogTitle').textContent = '添加账号'
    configure(current, true)
  } else {
    logoutTarget = target ?? { mode: 'single', account }
    const clearAll = logoutTarget.mode === 'all' || accounts.length <= 1
    if (logoutTarget.mode === 'all' && accounts.length > 1) {
      byId('dialogTitle').textContent = '确认退出全部账号？'
      byId('logoutDesc').textContent = '将清除本机保存的所有账号信息和用量缓存。同一本机用户下的其他用量面板也会退出，远程会话不受影响。'
      byId('confirmLogout').textContent = '退出全部'
    } else if (clearAll) {
      byId('dialogTitle').textContent = '确认退出登录？'
      byId('logoutDesc').textContent = '将清除本机保存的账号信息和用量缓存。同一本机用户下的其他用量面板也会退出，远程会话不受影响。'
      byId('confirmLogout').textContent = '退出登录'
    } else {
      const targetAccount = logoutTarget.mode === 'single' ? logoutTarget.account : account
      const isCurrent = targetAccount.id === account.id
      byId('dialogTitle').textContent = '确认移除账号？'
      const strong = document.createElement('strong')
      strong.textContent = targetAccount.username
      byId('logoutDesc').replaceChildren(
        '将移除账号 ', strong,
        ` 的本机登录信息和缓存${isCurrent ? '，并自动切换到其他已保存账号' : ''}。同一本机用户下的其他用量面板将同步更新。`
      )
      byId('confirmLogout').textContent = '移除账号'
    }
  }
  if (!dialog.open) dialog.showModal()
  if (view === 'switchForm') input('username').focus()
  if (view === 'logoutPrompt') byId('cancelLogout').focus()
  schedule()
}
function closeSettings(returnFocus = false) {
  if (!dialog.open) return
  if (dialog.contains(form)) form.hidden = true
  dialog.close()
  if (returnFocus && !accountWrap.hidden) settingsBtn.focus()
  schedule()
}
function schedule() {
  window.clearTimeout(timer)
  if (document.hidden || dialog.open || !accountMenu.hidden || !form.hidden || busy) return
  timer = window.setTimeout(() => run('read_monitor', {}, true), Math.min(60000, midnight(Date.now()) + 86400000 - Date.now() + 50))
}
async function run(name = 'read_monitor', args: Record<string,unknown> = {}, background = false) {
  if (busy) return
  busy = true
  if (background) header.dataset.bgRefresh = 'true'
  closeAccountMenu()
  window.clearTimeout(timer)
  clearPreviousDay()
  byId('stats').setAttribute('aria-busy', 'true')
  const prevConfirmText = byId('confirmLogout').textContent
  if (name === 'read_monitor' && !current) byId('quotaLabel').textContent = '正在读取今日用量和额度…'
  if (name === 'connect_account') byId('login').textContent = '等待密码框登录…'
  if (name === 'disconnect_account') byId('confirmLogout').textContent = '正在退出…'
  if (dialog.open) dialogMessage(
    name === 'connect_account' ? '请在系统密码框中登录…'
      : name === 'switch_account' ? '正在切换账号…'
      : args.forgetOnly ? '正在清除已保存的密码…'
      : '正在退出登录…'
  )
  else {
    setBadge(
      name === 'connect_account' ? '等待登录'
        : name === 'switch_account' ? '切换中' : '更新中',
      'idle',
      true
    )
  }
  const actions = document.querySelectorAll<HTMLButtonElement | HTMLInputElement>('header button:not(.picker button), #retry, form button, form input, dialog button')
  actions.forEach(b => b.disabled = true)
  groups.disabled = true
  if (name === 'select_group' && current?.snapshot && groups.selectedOptions.length) {
    groups.title = groups.selectedOptions[0].text
    byId('quotaState').textContent = ''
    drawAmounts(current.snapshot, current.account?.group)
  }
  try {
    let state: PanelState
    let tool = name
    let params = name === 'read_monitor' ? { ...args, remaining: 0 } : args
    while (true) {
      const started = Date.now()
      const result = await app.callServerTool({ name: tool, arguments: params },
        { timeout: tool === 'connect_account' ? 150000 : 30000 })
      const panel = result._meta?.panel as PanelState | undefined
      if (!panel || result.isError) throw new Error()
      state = panel
      if (!state.snapshot) break
      if (started < midnight(Date.now())) {
        clearPreviousDay()
        tool = 'read_monitor'
        params = { remaining: 0 }
        continue
      }
      if (current?.account?.id && state.account?.id && current.account.id !== state.account.id) {
        (byId('otherPeriods') as HTMLDetailsElement).open = false
      }
      current = state
      syncAccountHeader(state)
      closeSettings()
      byId('stats').hidden = byId('refresh').hidden = false
      form.hidden = true
      draw(state.snapshot, state.account?.group)
      if (!state.snapshot.pending?.length) return
      tool = 'read_monitor'
      params = { remaining: state.snapshot.pending.length }
    }
    if (state.error && !state.account && tool !== 'read_monitor') {
      if (dialog.open) {
        dialogMessage(errors[state.error], true)
        return
      }
      if (name === 'select_group' && current?.snapshot) draw(current.snapshot, current.account?.group)
      warning(errors[state.error], retryableProblems.has(state.error))
      setBadge('未完成')
      return
    }
    current = state
    analysis.update(undefined)
    syncAccountHeader(state)
    closeSettings()
    byId('stats').hidden = true
    byId('refresh').hidden = !state.error
    document.title = '今日用量'
    setBadge(state.error ? '需处理' : '未登录', state.error ? '' : 'idle')
    warning(state.error ? errors[state.error] : '', !!state.error && retryableProblems.has(state.error))
    configure(state)
  } catch {
    if (dialog.open) {
      dialogMessage('插件响应超时或操作失败，请关闭弹窗并刷新确认账号状态。', true)
      return
    }
    if (!current) {
      byId('quotaLabel').textContent = '额度暂不可用'
      quota.setAttribute('aria-busy', 'false')
      setFooter('未获取到数据')
      document.querySelectorAll('.loading').forEach(node => node.classList.remove('loading'))
    }
    if (current?.snapshot) {
      const snapshot = current.snapshot
      for (const key of snapshot.pending ?? (name === 'read_monitor' ? ['usage','rate','quotas','health'] as const : [])) {
        const reading = snapshot[key]
        if (reading) reading.error = 'offline'
      }
      delete snapshot.pending
      draw(snapshot, current.account?.group)
    }
    warning('插件响应超时或读取失败，请点击重试。', true)
    setBadge('未更新')
    byId('refresh').hidden = false
    document.title = '用量未更新'
  } finally {
    busy = false
    delete header.dataset.bgRefresh
    byId('login').textContent = '继续登录'
    byId('confirmLogout').textContent = prevConfirmText || '退出登录'
    byId('stats').setAttribute('aria-busy', 'false')
    groups.disabled = groups.options.length < 2
    actions.forEach(b => b.disabled = false)
    document.querySelectorAll<HTMLButtonElement>('header button:not(.picker button), dialog button').forEach(b => b.disabled = false)
    schedule()
  }
}
function setPaceMode(mode: PaceMode) {
  paceMode = mode
  if (current?.snapshot) drawAmounts(current.snapshot, current.account?.group)
}
function togglePaceMode() {
  const next: PaceMode = paceMode === 'realtime' ? 'day' : 'realtime'
  setPaceMode(next)
  try { localStorage.setItem(paceModeKey, next) } catch { /* 仅在当前面板生效。 */ }
}
try { if (localStorage.getItem(paceModeKey) === 'day') paceMode = 'day' } catch { /* 宿主可能禁用本地存储。 */ }
paceModeBtn.onclick = togglePaceMode
function setPrivacy(hidden: boolean) {
  privacy.setAttribute('aria-pressed', String(hidden))
  privacy.title = hidden ? '显示金额' : '隐藏金额'
  if (current?.snapshot) drawAmounts(current.snapshot, current.account?.group)
  analysis.update(current?.snapshot, current?.account?.id, hidden)
}
try { setPrivacy(localStorage.getItem(privacyKey) === 'true') } catch { /* 宿主可能禁用本地存储。 */ }
privacy.onclick = () => {
  const hidden = privacy.getAttribute('aria-pressed') !== 'true'
  setPrivacy(hidden)
  try { localStorage.setItem(privacyKey, String(hidden)) } catch { /* 仅在当前面板生效。 */ }
}
const copyTimers = new WeakMap<HTMLElement, number>()
async function copyValue(value: string, status: HTMLElement) {
  const isToken = status.id === 'tokenCopy'
  window.clearTimeout(copyTimers.get(status))
  try {
    await navigator.clipboard.writeText(value)
    if (isToken) {
      status.dataset.mode = 'toast'
      byId('tokens').dataset.copied = 'true'
    }
    status.textContent = '已复制'
    copyTimers.set(status, window.setTimeout(() => {
      if (status.textContent === '已复制') {
        status.textContent = ''
        delete status.dataset.mode
        if (isToken) delete byId('tokens').dataset.copied
      }
    }, 1800))
  } catch {
    delete status.dataset.mode
    if (isToken) delete byId('tokens').dataset.copied
    status.textContent = isToken ? '请手动复制 ' + value : '请手动复制账号'
  }
}
byId('tokens').onclick = () => {
  const total = current?.snapshot?.usage.data?.totalTokens
  if (total != null) void copyValue(String(total), byId('tokenCopy'))
}
byId('copyAccount').onclick = () => void copyValue(byId('accountName').textContent!, byId('accountCopy'))
byId('refresh').onclick = byId('retry').onclick = () => run('read_monitor', { force:true })
settingsBtn.onclick = () => {
  if (!accountMenu.hidden) closeAccountMenu()
  else openAccountMenu()
}
accountMenu.onkeydown = e => {
  if (e.key === 'Escape') {
    e.preventDefault()
    closeAccountMenu(true)
    return
  }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const items = [...accountMenu.querySelectorAll<HTMLButtonElement>('button')]
    if (!items.length) return
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    const next = (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
    items[next].focus()
  }
}
function dismissAccountMenu(e: Event) {
  if (!accountMenu.hidden && !e.composedPath().includes(accountWrap)) closeAccountMenu()
}
document.addEventListener('pointerdown', dismissAccountMenu)
document.addEventListener('focusin', dismissAccountMenu)
byId('menuAddAccount').onclick = () => showSettings('switchForm')
byId('menuManageAccount').onclick = () => showSettings('accountSummary')
byId('manageLogin').onclick = () => {
  const account = current?.account
  if (!account) return
  const { id, provider, address, username, autoLogin } = account
  if (autoLogin) void run('disconnect_account', { id, forgetOnly:true })
  else void run('connect_account', { provider, address, username, autoLogin: true })
}
byId('switchAccount').onclick = () => showSettings('switchForm')
byId('backSettings').onclick = () => {
  showSettings('accountSummary')
  byId('switchAccount').focus()
}
byId('logout').onclick = byId('clearAccount').onclick = () => {
  if (current?.account) showSettings('logoutPrompt', { mode: 'single', account: current.account })
}
byId('logoutAll').onclick = () => showSettings('logoutPrompt', { mode: 'all' })
byId('cancelLogout').onclick = () => {
  if (!current?.snapshot) return closeSettings()
  showSettings('accountSummary')
  byId(logoutTarget.mode === 'all' ? 'logoutAll' : 'logout').focus()
}
byId('confirmLogout').onclick = () => run('disconnect_account',
  logoutTarget.mode === 'all' ? { all: true } : { id: logoutTarget.account.id })
byId('closeSettings').onclick = () => closeSettings(true)
dialog.oncancel = e => {
  e.preventDefault()
  if (!busy) closeSettings(true)
}
dialog.onclick = e => {
  if (!busy && e.target === dialog) closeSettings(true)
}
groups.onchange = () => run('select_group', { id:groups.value, ...(current?.account?.id ? { accountId: current.account.id } : {}) })
form.oninput = e => {
  if (current?.account?.autoLogin && !dialog.open && e.target !== input('autoLogin')) {
    input('autoLogin').checked = false
  }
}
form.onsubmit = e => {
  e.preventDefault()
  void run('connect_account', { provider:select('provider').value, address:input('address').value.trim(),
    username:input('username').value.trim(), autoLogin:input('autoLogin').checked })
}
document.onvisibilitychange = () => {
  if (!document.hidden && !dialog.open && accountMenu.hidden && form.hidden) void run('read_monitor', {}, true)
  else schedule()
}
function withoutTransition(update: () => void) {
  document.documentElement.dataset.switching = ''
  update()
  void document.documentElement.offsetHeight
  delete document.documentElement.dataset.switching
}
function bindPicker(id: string, apply: (value: string, label: string) => void) {
  const button = byId(id)
  const menu = byId(button.getAttribute('aria-controls')!)
  const key = 'usage-monitor.' + id
  const choices = menu.querySelectorAll<HTMLInputElement>('input')
  const selected = () => menu.querySelector<HTMLInputElement>(':checked')!
  function update() {
    const choice = selected()
    const label = choice.parentElement!.textContent!
    button.title = menu.getAttribute('aria-label') + ' · ' + label
    button.setAttribute('aria-label', button.title)
    apply(choice.value, label)
  }
  try {
    const saved = localStorage.getItem(key)
    choices.forEach(choice => { if (choice.value === saved) choice.checked = true })
  } catch { /* 宿主可能禁用本地存储。 */ }
  update()
  function close(returnFocus = false) {
    menu.hidden = true
    button.setAttribute('aria-expanded', 'false')
    if (returnFocus) button.focus()
  }
  choices.forEach(choice => {
    choice.onchange = () => {
      update()
      try { localStorage.setItem(key, choice.value) } catch { /* 仅在当前面板生效。 */ }
    }
    choice.onclick = e => { if (e.detail) close(true) }
  })
  button.onclick = () => {
    if (!menu.hidden) return close()
    closeAccountMenu()
    menu.hidden = false
    button.setAttribute('aria-expanded', 'true')
    selected().focus()
  }
  menu.onkeydown = e => {
    if (e.key === 'Escape' || (e.target instanceof HTMLInputElement && ['Enter',' '].includes(e.key))) {
      e.preventDefault()
      close(true)
    }
  }
  function dismiss(e: Event) {
    if (!menu.hidden && !e.composedPath().includes(button.parentElement!)) close()
  }
  document.addEventListener('pointerdown', dismiss)
  document.addEventListener('focusin', dismiss)
  return close
}
const closePalette = bindPicker('palette', value => {
  withoutTransition(() => { document.documentElement.dataset.palette = value })
})
const glass = byId('glass')
const glassKey = 'usage-monitor.glass'
function setGlass(enabled: boolean) {
  withoutTransition(() => {
    document.documentElement.toggleAttribute('data-glass', enabled)
    glass.setAttribute('aria-checked', String(enabled))
  })
}
try { if (localStorage.getItem(glassKey) === 'false') setGlass(false) } catch { /* 宿主可能禁用本地存储。 */ }
glass.onclick = () => {
  const enabled = glass.getAttribute('aria-checked') !== 'true'
  setGlass(enabled)
  try { localStorage.setItem(glassKey, String(enabled)) } catch { /* 仅在当前面板生效。 */ }
}
let hostTheme = ''
let themeMode = 'auto'
function applyTheme() {
  const value = themeMode === 'auto' ? hostTheme : themeMode
  if (document.documentElement.style.colorScheme !== value) {
    withoutTransition(() => { document.documentElement.style.colorScheme = value })
  }
}
const closeTheme = bindPicker('theme', (value, label) => {
  themeMode = value
  byId('themeIcon').setAttribute('href', '#theme-' + value)
  byId('themeLabel').textContent = value === 'auto' ? '跟随' : label
  applyTheme()
})
function closePickers() {
  closePalette()
  closeTheme()
}
function updateHostTheme(value?: string) {
  if (!value) return
  hostTheme = value
  applyTheme()
}
app.onhostcontextchanged = ctx => updateHostTheme(ctx.theme)
app.connect().then(() => {
  updateHostTheme(app.getHostContext()?.theme)
  return run()
}).catch(() => {
  byId('stats').hidden = true
  setBadge('未连接')
  warning('请在支持 MCP Apps 的 Codex 面板中打开。')
})
