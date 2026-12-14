import { App } from '@modelcontextprotocol/ext-apps'
import { limiting, midnight, type Problem, type Snapshot } from '../core'
import type { PanelState } from '../panel'

const app = new App({ name: 'usage-monitor', version: '1.1.2' })
const byId = (id: string) => document.getElementById(id)!
const form = document.querySelector('form')!
const select = (id: string) => byId(id) as HTMLSelectElement
const input = (id: string) => byId(id) as HTMLInputElement
const groups = select('groups')
const errors: Record<Problem, string> = {
  offline: '暂时无法连接服务，请检查网络和服务地址。',
  invalid: '服务返回的数据不完整，请检查地址和接口版本。',
  forbidden: '账号没有访问权限，请检查分组或账号权限。',
  busy: '请求过于频繁，稍后会自动重试。',
  expired: '登录失败或会话已过期，请重新登录。',
  address: '请填写 HTTPS 服务根地址，不要包含 /api/v1、查询参数或凭据。',
  cancelled: '已取消登录。',
  storage: '无法打开本机密码框或读写凭据，请检查 Windows 用户权限。'
}
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })
const percent = (v: number) => (v * 100).toFixed(1) + '%'
const time = (v: number | null) => v === null ? '--' :
  new Date(v).toLocaleTimeString('zh-CN', { timeZone:'Asia/Shanghai', hour12:false })
function metric(id: string, value: number | null | undefined, format: (v: number) => string) {
  byId(id).textContent = value == null ? '--' : format(value)
  byId(id).title = value == null ? '暂不可用' : String(value)
}
function warning(text = '') {
  byId('error').textContent = text
  byId('error').hidden = !text
  byId('badge').dataset.alert = String(!!text)
}
function draw(snapshot: Snapshot, selected?: string) {
  const { usage, quotas, rate, pending = [] } = snapshot
  const u = usage.data
  const money = (n: number) => (u?.currency === 'USD' || !u ? '$' : u.currency + ' ') +
    (n >= 10000 ? compact.format(n) : n.toFixed(2))
  metric('tokens', u?.totalTokens, compact.format)
  metric('requests', u?.requests, v => v < 10000 ? v.toLocaleString('en-US') : compact.format(v))
  metric('cache', rate ? rate.data : u?.cacheRate, percent)
  metric('cost', u?.actualCost, money)
  const all = quotas.data ?? []
  const group = all.find(q => q.id === selected) ?? all[0]
  groups.replaceChildren(...all.map(q => new Option(q.name, q.id)))
  if (group) groups.value = group.id
  groups.disabled = busy || all.length < 2
  groups.hidden = !group
  const w = limiting(group)
  const ratio = w ? w.used / w.limit : 0
  const color = ratio >= .95 ? 'red' : ratio >= .8 ? 'orange' : ratio >= .6 ? 'amber' : 'safe'
  const periods = { daily:'日额度', weekly:'周额度', monthly:'月额度', total:'总额度' }
  byId('quotaLabel').textContent = w ? periods[w.period] + ' ' + percent(ratio)
    : group ? '不限额' : quotas.data ? '暂无可用分组' : pending.includes('quotas') ? '正在读取额度…' : '额度暂不可用'
  byId('stats').style.setProperty('--gauge', 'var(--' + color + ')')
  const meter = byId('meter')
  meter.hidden = !w
  meter.style.setProperty('--percent', percent(Math.min(1,ratio)))
  meter.setAttribute('aria-valuenow', String(Math.min(100, ratio * 100)))
  byId('left').textContent = w ? '剩余 ' + money(Math.max(0,w.limit - w.used)) + ' / ' + money(w.limit) : ''
  byId('reset').textContent = w?.resetsAt ? new Date(w.resetsAt).toLocaleString('zh-CN',
    { timeZone:'Asia/Shanghai', month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' }) + ' 重置' : ''
  const problem = usage.error ?? quotas.error ?? rate?.error
  const sameTime = !problem && !pending.length && usage.at != null &&
    time(usage.at) === time(quotas.at) && (!rate || time(usage.at) === time(rate.at))
  byId('rateTime').hidden = !rate || sameTime
  byId('quotaTime').hidden = sameTime
  for (const [id, label, key] of [['usageTime','用量','usage'],['rateTime','缓存率','rate'],['quotaTime','额度','quotas']] as const) {
    const reading = snapshot[key]
    if (!reading) continue
    const status = pending.includes(key) ? (reading.at == null ? '加载中' : '上次')
      : reading.error ? (reading.at == null ? '不可用' : '旧数据') : ''
    byId(id).textContent = sameTime ? '更新时间 ' + time(reading.at) + '（北京时间）'
      : label + ' ' + time(reading.at) + (status ? ' · ' + status : '')
    byId(id).title = '北京时间'
  }
  warning(problem ? errors[problem] : '')
  const partial = !!problem || !u || u.cacheRate === null
  byId('badge').textContent = pending.length ? '更新中' : partial ? '部分不可用' : '已同步'
  document.title = (problem ? '待更新 · ' : '') + (u?.actualCost != null ? money(u.actualCost) : '今日用量') +
    (w ? ' · ' + Math.round(ratio * 100) + '%' : '')
}
let busy = false
let timer: number | undefined
let current: PanelState | undefined
function clearPreviousDay() {
  if (!current?.snapshot) return
  const snapshot = current.snapshot
  const at = snapshot.usage.at ?? snapshot.quotas.at ?? snapshot.rate?.at
  if (at == null || at >= midnight(Date.now())) return
  const empty = { data:null, at:null, error:null }
  current.snapshot = { usage:{ ...empty }, rate:{ ...empty }, quotas:{ ...empty }, pending:['usage','rate','quotas'] }
  draw(current.snapshot)
}
function configure(state: PanelState) {
  const { sources, account } = state
  form.hidden = false
  select('provider').replaceChildren(...sources.map(p => new Option(p.name, p.id)))
  if (account) select('provider').value = account.provider
  input('address').value = account?.address ?? ''
  input('username').value = account?.username ?? ''
  byId('logout').hidden = !account
}
function schedule() {
  window.clearTimeout(timer)
  if (document.hidden || !form.hidden || busy) return
  timer = window.setTimeout(() => run(), Math.min(60000, midnight(Date.now()) + 86400000 - Date.now() + 50))
}
async function run(name = 'read_monitor', args: Record<string,unknown> = {}) {
  if (busy) return
  busy = true
  window.clearTimeout(timer)
  clearPreviousDay()
  byId('stats').setAttribute('aria-busy', 'true')
  if (name === 'read_monitor' && !current) byId('quotaLabel').textContent = '正在读取今日用量和额度…'
  byId('badge').textContent = name === 'connect_account' ? '等待登录' : '更新中'
  const actions = document.querySelectorAll<HTMLButtonElement>('button:not(#palette)')
  actions.forEach(b => b.disabled = true)
  groups.disabled = true
  const previousGroup = current?.account?.group ?? current?.snapshot?.quotas.data?.[0]?.id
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
      current = state
      byId('stats').hidden = byId('settings').hidden = byId('refresh').hidden = false
      form.hidden = true
      draw(state.snapshot, state.account?.group)
      if (!state.snapshot.pending?.length) return
      tool = 'read_monitor'
      params = { remaining: state.snapshot.pending.length }
    }
    if (state.error && !state.account && tool !== 'read_monitor') {
      warning(errors[state.error])
      byId('badge').textContent = '未完成'
      if (name === 'select_group' && previousGroup) groups.value = previousGroup
      return
    }
    current = state
    byId('stats').hidden = byId('settings').hidden = true
    byId('refresh').hidden = !state.error
    document.title = '今日用量'
    byId('badge').textContent = state.error ? '需处理' : '未登录'
    warning(state.error ? errors[state.error] : '')
    configure(state)
  } catch {
    if (name === 'select_group' && previousGroup) groups.value = previousGroup
    if (!current) byId('quotaLabel').textContent = '额度暂不可用'
    if (current?.snapshot?.pending) {
      const snapshot = current.snapshot
      for (const key of snapshot.pending ?? []) {
        const reading = snapshot[key]
        if (reading) reading.error = 'offline'
      }
      delete snapshot.pending
      draw(snapshot, current.account?.group)
    }
    warning('插件响应超时或读取失败，请点击刷新重试。')
    byId('badge').textContent = '未更新'
    byId('refresh').hidden = false
    document.title = '用量未更新'
  } finally {
    busy = false
    byId('stats').setAttribute('aria-busy', 'false')
    groups.disabled = groups.options.length < 2
    actions.forEach(b => b.disabled = false)
    schedule()
  }
}
byId('refresh').onclick = () => run('read_monitor', { force:true })
byId('settings').onclick = () => {
  if (!current) return
  if (form.hidden) configure(current)
  else form.hidden = true
  schedule()
}
groups.onchange = () => run('select_group', { id:groups.value })
form.onsubmit = e => {
  e.preventDefault()
  void run('connect_account', { provider:select('provider').value, address:input('address').value.trim(),
    username:input('username').value.trim() })
}
byId('logout').onclick = () => run('disconnect_account')
document.onvisibilitychange = () => {
  if (!document.hidden && form.hidden) void run()
  else schedule()
}
const palette = byId('palette')
const palettes = byId('palettes')
const paletteKey = 'usage-monitor.palette'
const choices = palettes.querySelectorAll<HTMLInputElement>('input')
function applyPalette(choice: HTMLInputElement) {
  document.documentElement.dataset.palette = choice.value
  palette.title = '配色主题 · ' + choice.parentElement!.textContent
}
try {
  const saved = localStorage.getItem(paletteKey)
  choices.forEach(choice => { if (choice.value === saved) choice.checked = true })
} catch { /* 宿主可能禁用本地存储。 */ }
applyPalette(palettes.querySelector<HTMLInputElement>(':checked')!)
choices.forEach(choice => {
  choice.onchange = () => {
    applyPalette(choice)
    try { localStorage.setItem(paletteKey, choice.value) } catch { /* 仅在当前面板生效。 */ }
  }
})
palette.onclick = () => {
  palettes.hidden = !palettes.hidden
  palette.setAttribute('aria-expanded', String(!palettes.hidden))
}
palettes.onkeydown = e => {
  if (e.key === 'Escape') {
    palette.click()
    palette.focus()
  }
}
function theme(value?: string) {
  if (value) document.documentElement.style.colorScheme = value
}
app.onhostcontextchanged = ctx => theme(ctx.theme)
app.connect().then(() => {
  theme(app.getHostContext()?.theme)
  return run()
}).catch(() => {
  byId('stats').hidden = true
  byId('badge').textContent = '未连接'
  warning('请在支持 MCP Apps 的 Codex 面板中打开。')
})
