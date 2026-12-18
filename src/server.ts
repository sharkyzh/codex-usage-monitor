import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import { z } from 'zod'
import { version } from '../package.json'
import { limiting, Monitor, MonitorError, problemOf, shanghaiDay, type DetailKind, type Problem, type Snapshot } from './core'
import { providers } from './providers'
import { AccountStore, passwordPrompt, type Account } from './accounts'
import type { AccountSummary, PanelState } from './panel'

const server = new McpServer({ name: 'usage-monitor', version })
const uri = 'ui://usage-monitor/today.html'
const html = readFileSync(join(__dirname, 'panel.html'), 'utf8')
const store = new AccountStore()
const sources = Array.from(providers, ([id, p]) => ({ id, name: p.name }))
const monitors = new Map<string, { session: string, monitor: Monitor, savedAt: number }>()
function adapter(id: string) {
  const provider = providers.get(id)
  if (!provider) throw new MonitorError('invalid')
  return provider
}
function summary({ id, username, address, provider, group, password }: Account): AccountSummary {
  return { id, username, address, provider, autoLogin: !!password, ...(group ? { group } : {}) }
}
function pruneMonitors(accounts: Account[]) {
  const byId = new Map(accounts.map(a => [a.id, a]))
  for (const [id, entry] of monitors) {
    const current = byId.get(id)
    if (!current || current.session !== entry.session) monitors.delete(id)
  }
}

async function state(force = false, remaining?: number): Promise<PanelState> {
  let { activeId, accounts } = await store.readState()
  pruneMonitors(accounts)
  let account = accounts.find(a => a.id === activeId)
  if (!account) return { sources }
  const result = await readAccount(account, 'all', force, remaining)
  if (result.error && account.password) {
    accounts = (await store.readState()).accounts
    account = accounts.find(a => a.id === activeId)
    if (!account) return { sources }
  }
  return { sources, account: summary(account), accounts: accounts.map(summary), ...result }
}

async function renew(account: Account) {
  // A different panel may have signed out, forgotten the password or signed in
  // again while the expired request was in flight.
  const current = (await store.readState()).accounts.find(a => a.id === account.id)
  if (!current) throw new MonitorError('expired')
  if (current.session !== account.session) return current
  const { id, address, provider, username, password } = account
  if (!password || current.password !== password) throw new MonitorError('expired')
  let session: string
  try {
    session = await adapter(provider).login(address, username, async root => {
      if (root !== address) throw new MonitorError('address')
      return password
    })
  } catch (e) {
    // Stop retrying rejected credentials, but keep them across temporary outages.
    if (['expired', 'forbidden'].includes(problemOf(e))) {
      await store.updateLogin(id, { previous: account, forget: true })
    }
    throw e
  }
  return store.updateLogin(id, { previous: account, session })
}

async function withSession<T>(account: Account, read: (current: Account, retry: boolean) => Promise<T>): Promise<T | { error:Problem }> {
  let current = account
  let retry = false
  try {
    while (true) {
      try { return await read(current,retry) }
      catch (e) {
        if (problemOf(e) !== 'expired') throw e
        if (monitors.get(current.id)?.session === current.session) monitors.delete(current.id)
        await store.clearSnapshot(current)
        if (!current.password) throw e
        if (retry) {
          await store.updateLogin(current.id, { previous:current, forget:true })
          throw e
        }
        current = await renew(current)
        retry = true
      }
    }
  } catch (e) { return { error: problemOf(e) } }
}

async function readAccount(saved: Account, scope: 'all' | 'usage' | 'quotas', force = false, remaining?: number):
  Promise<{ snapshot:Snapshot, error?:never } | { snapshot?:never, error:Problem }> {
  return withSession(saved, async (account, retry) => {
    let current = monitors.get(account.id)
    if (!current || current.session !== account.session) {
      const source = adapter(account.provider).connect(account.session)
      const cached = await store.readSnapshot(account)
      current = { session: account.session, monitor: new Monitor(source, cached), savedAt: 0 }
      monitors.set(account.id, current)
    }
    // Wait for all requested metrics after renewal so polling cannot restart login.
    const snapshot = await current.monitor.read(force || retry, Date.now(), retry ? undefined : remaining, scope)
    const newest = Math.max(snapshot.usage.at ?? 0, snapshot.quotas.at ?? 0, snapshot.rate?.at ?? 0, snapshot.health?.at ?? 0)
    if (!snapshot.pending && monitors.get(account.id) === current && newest > current.savedAt) {
      await store.saveSnapshot(account, snapshot).then(() => { current.savedAt = newest })
        .catch(() => console.error('[usage-monitor] cache write failed'))
    }
    return { snapshot }
  })
}

async function respond(get: () => Promise<PanelState>) {
  let panel: PanelState
  try { panel = await get() }
  catch (e) { panel = { sources, error: problemOf(e) } }
  return { content: [], _meta: { panel } }
}

registerAppResource(server, '今日统计', uri, {}, async () => ({
  contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html,
    _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] } } } }]
}))
registerAppTool(server, 'show_monitor', {
  title: '今日用量', description: '打开今日 Token、请求、缓存率、消费和分组额度统计面板。',
  inputSchema: {}, annotations: { readOnlyHint: true },
  _meta: { ui: { resourceUri: uri }, 'openai/ui': { entrypoints: [{ type: 'global' }, { type: 'thread' }] } }
}, async () => ({ content: [{ type: 'text', text: '请在用量面板中查看统计。' }] }))

const appOnly = { ui: { visibility: ['app'] as ['app'] } }
const detailField = z.enum(['performance','model','lastHour']).optional()
async function readDetail(account: Account, kind: DetailKind) {
  const at = Date.now()
  return withSession(account, async a => {
    const source = adapter(a.provider).connect(a.session)
    if (!source.getDetail) throw new MonitorError('invalid')
    return { ...await source.getDetail(new Date(at), kind), at, accountId:a.id }
  })
}
registerAppTool(server, 'read_monitor', {
  title: '读取用量', inputSchema: { force: z.boolean().optional(), remaining: z.int().min(0).max(4).optional(), detail:detailField },
  annotations: { readOnlyHint: true }, _meta: appOnly
}, async ({ force, remaining, detail }) => {
  if (!detail) return respond(() => state(force, remaining))
  try {
    const account = await store.read()
    return { content:[], _meta:{ detail:account ? await readDetail(account, detail) : { error:'expired' } } }
  } catch (e) { return { content:[], _meta:{detail:{error:problemOf(e)}} } }
})

const field = z.string().trim().min(1).max(256).regex(/^[^\p{Cc}\p{Cf}]+$/u)
const accountIdField = z.string().regex(/^[0-9a-f]{16}$/)
registerAppTool(server, 'connect_account', {
  title: '打开本机密码框并登录', inputSchema: { provider: field, address: field, username: field, autoLogin: z.boolean().optional() },
  annotations: { readOnlyHint: false, destructiveHint: false }, _meta: appOnly
}, ({ provider, address, username, autoLogin = false }) => respond(async () => {
  let verifiedAddress = address
  let password: string | undefined
  const session = await adapter(provider).login(address, username, async root => {
    verifiedAddress = root
    const entered = await passwordPrompt(root, username, autoLogin)
    if (autoLogin) password = entered
    return entered
  })
  await store.upsert({ provider, username, address: verifiedAddress, session, password })
  return state(false, 0)
}))

registerAppTool(server, 'switch_account', {
  title: '切换账号', inputSchema: { id: accountIdField },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }, _meta: appOnly
}, ({ id }) => respond(async () => {
  await store.activate(id)
  return state(false, 0)
}))

registerAppTool(server, 'select_group', {
  title: '选择分组', inputSchema: { id: field, accountId: accountIdField.optional() },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }, _meta: appOnly
}, ({ id, accountId }) => respond(async () => {
  const { activeId, accounts } = await store.readState()
  pruneMonitors(accounts)
  const account = activeId ? accounts.find(a => a.id === activeId) : undefined
  if (!account) throw new MonitorError('expired')
  if (accountId && account.id !== accountId) return state(false, 0)
  const { snapshot, error } = await readAccount(account, 'quotas')
  if (!snapshot) throw new MonitorError(error)
  if (!snapshot.quotas.data?.some(q => q.id === id)) throw new MonitorError('invalid')
  await store.setGroup(account.id, id)
  return state()
}))

registerAppTool(server, 'disconnect_account', {
  title: '清除本机登录信息', inputSchema: {
    id: accountIdField.optional(), all: z.boolean().optional(), forgetOnly: z.boolean().optional()
  },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }, _meta: appOnly
}, ({ id, all, forgetOnly }) => respond(async () => {
  if (forgetOnly) {
    if (!id || all) throw new MonitorError('invalid')
    await store.updateLogin(id, { forget: true })
    return state(false, 0)
  }
  const next = await store.remove(all || !id ? undefined : id)
  pruneMonitors(next.accounts)
  if (!next.activeId) return { sources }
  return state(false, 0)
}))

// Chat responses are visible to the model. Never pass panel state or stored accounts through.
async function chat(get: () => Promise<Record<string, unknown>>) {
  const result = await get().catch(e => ({ error: problemOf(e) }))
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(result) }],
    structuredContent: result,
    isError: !!result.error
  }
}

server.registerTool('list_accounts', {
  title: '列出用量监控账号',
  description: '列出本机已保存的用量监控账号 ID、用户名和当前账号 ID，不验证登录是否过期。',
  inputSchema: {}, annotations: { readOnlyHint: true, openWorldHint: false }
}, () => chat(async () => {
  const { activeId, accounts } = await store.readState()
  return { activeId, accounts: accounts.map(({ id, username }) => ({ id, username })) }
}))

server.registerTool('set_active_account', {
  title: '切换用量监控账号',
  description: '仅在用户明确要求切换时使用。将 list_accounts 返回的账号 id 作为 accountId，切换本机所有用量面板的当前账号，不改变 Codex 登录。',
  inputSchema: { accountId: accountIdField },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }
}, ({ accountId }) => chat(async () => {
  const { activeId } = await store.activate(accountId)
  return { activeId }
}))

const queryFields = { accountId: accountIdField.optional(), force: z.boolean().optional() }
server.registerTool('get_today_usage', {
  title: '查询今日用量',
  description: '按北京时间查询今日 Token、成本、缓存率、总请求 requests 及成功请求 successRequests。approximate 标志表示近似值。detail 可选 lastHour（滚动一小时）、performance（延迟）、model（模型热点）。force 强制刷新。各项 Error 非空表示旧值或缺失。查询不切换账号。',
  inputSchema: { ...queryFields, detail:detailField }, annotations: { readOnlyHint: true }
}, ({ accountId, force, detail }) => chat(async () => {
  const { activeId, accounts } = await store.readState()
  pruneMonitors(accounts)
  const account = accounts.find(a => a.id === (accountId ?? activeId))
  if (!account) return { error: accountId ? 'account_not_found' : 'not_signed_in' }
  const { snapshot, error } = await readAccount(account, 'usage', force)
  if (!snapshot) return { error }
  const { usage, rate, health } = snapshot
  const { points: _costPoints, ...cost } = usage.data ?? {}
  const { points: _requestPoints, totalRequests, ...counts } = health?.data ?? {}
  return {
    accountId: account.id, date: shanghaiDay(usage.at ?? health?.at ?? rate?.at ?? Date.now()),
    ...cost, ...counts,
    totalTokens: usage.data?.totalTokens ?? null, requests: totalRequests ?? usage.data?.requests ?? null,
    actualCost: usage.data?.actualCost ?? null, currency: usage.data?.currency ?? null,
    cacheRate: rate ? rate.data : usage.data?.cacheRate ?? null,
    usageAt: usage.at, usageError: usage.error, cacheRateAt: rate ? rate.at : usage.at,
    cacheRateError: rate ? rate.error : usage.error,
    healthAt: health?.at ?? null, healthError: health?.error ?? null,
    ...(detail ? { detail:await readDetail(account, detail) } : {}),
    error: !usage.data && rate?.data == null && !health?.data ? usage.error ?? rate?.error ?? health?.error : null
  }
}))

server.registerTool('get_quotas', {
  title: '查询分组额度',
  description: '查询当前账号各分组的额度、剩余金额和重置时间。可指定 accountId 或传 allAccounts=true 查询所有账号，不切换账号。force 可强制刷新，带刷新错误的数值是旧数据。',
  inputSchema: { ...queryFields, allAccounts: z.boolean().optional() }, annotations: { readOnlyHint: true }
}, ({ accountId, allAccounts, force }) => chat(async () => {
  if (allAccounts && accountId) return { error: 'conflicting_account_scope' }
  const { activeId, accounts } = await store.readState()
  pruneMonitors(accounts)
  const targets = allAccounts ? accounts : accounts.filter(a => a.id === (accountId ?? activeId))
  if (!targets.length) return { error: accountId ? 'account_not_found' : 'not_signed_in' }
  const results = await Promise.all(targets.map(async account => {
    const { snapshot, error } = await readAccount(account, 'quotas', force)
    const quotas = snapshot?.quotas
    const groups = quotas?.data
    const selected = groups?.find(q => q.id === account.group) ?? groups?.[0]
    return {
      accountId: account.id, selectedGroupId: selected?.id ?? null,
      updatedAt: quotas?.at ?? null, error: error ?? quotas?.error ?? null,
      groups: groups?.map(group => ({
        id: group.id, name: group.name, unlimited: !group.windows.length,
        limitingPeriod: limiting(group)?.period ?? null,
        windows: group.windows.map(w => ({ ...w, remaining: Math.max(0, w.limit - w.used) }))
      })) ?? null
    }
  }))
  const unavailable = results.every(r => r.groups === null)
  return { currency: 'USD', accounts: results,
    error: unavailable ? (results.length === 1 ? results[0].error : 'quotas_unavailable') : null }
}))

void server.connect(new StdioServerTransport())
