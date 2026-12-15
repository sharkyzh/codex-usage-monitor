import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import { z } from 'zod'
import { version } from '../package.json'
import { Monitor, MonitorError, problemOf } from './core'
import { providers } from './providers'
import { AccountStore, passwordPrompt, type Account } from './windows'
import type { AccountSummary, PanelState } from './panel'

const server = new McpServer({ name: 'usage-monitor', version })
const uri = 'ui://usage-monitor/today.html'
const html = readFileSync(join(__dirname, 'panel.html'), 'utf8')
const store = new AccountStore()
const sources = Array.from(providers, ([id, p]) => ({ id, name: p.name }))
const monitors = new Map<string, { account: Account, monitor: Monitor, savedAt: number }>()
function adapter(id: string) {
  const provider = providers.get(id)
  if (!provider) throw new MonitorError('invalid')
  return provider
}
function summary({ id, username, address, provider, group }: Account): AccountSummary {
  return { id, username, address, provider, ...(group ? { group } : {}) }
}
function pruneMonitors(accounts: Account[]) {
  const byId = new Map(accounts.map(a => [a.id, a]))
  for (const [id, entry] of monitors) {
    const current = byId.get(id)
    if (!current || current.session !== entry.account.session) monitors.delete(id)
  }
}

async function state(force = false, remaining?: number): Promise<PanelState> {
  const { activeId, accounts } = await store.readState()
  pruneMonitors(accounts)
  const account = activeId ? accounts.find(a => a.id === activeId) : undefined
  if (!account) return { sources }
  const base: PanelState = { sources, account: summary(account), accounts: accounts.map(summary) }
  try {
    let current = monitors.get(account.id)
    if (!current) {
      const source = adapter(account.provider).connect(account.session)
      const cached = await store.readSnapshot(account)
      current = { account, monitor: new Monitor(source, cached), savedAt: 0 }
      monitors.set(account.id, current)
    } else {
      current.account = account
    }
    const snapshot = await current.monitor.read(force, Date.now(), remaining)
    const newest = Math.max(snapshot.usage.at ?? 0, snapshot.quotas.at ?? 0, snapshot.rate?.at ?? 0)
    if (!snapshot.pending && monitors.get(account.id) === current && newest > current.savedAt) {
      await store.saveSnapshot(account, snapshot).then(() => { current.savedAt = newest })
        .catch(() => console.error('[usage-monitor] cache write failed'))
    }
    return { ...base, snapshot }
  } catch (e) {
    const error = problemOf(e)
    if (error === 'expired') {
      monitors.delete(account.id)
      await store.clearSnapshot(account)
    }
    return { ...base, error }
  }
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
registerAppTool(server, 'read_monitor', {
  title: '读取用量', inputSchema: { force: z.boolean().optional(), remaining: z.int().min(0).max(3).optional() },
  annotations: { readOnlyHint: true }, _meta: appOnly
}, ({ force, remaining }) => respond(() => state(force, remaining)))

const field = z.string().trim().min(1).max(256).regex(/^[^\p{Cc}\p{Cf}]+$/u)
const accountIdField = z.string().regex(/^[0-9a-f]{16}$/)
registerAppTool(server, 'connect_account', {
  title: '打开本机密码框并登录', inputSchema: { provider: field, address: field, username: field },
  annotations: { readOnlyHint: false, destructiveHint: false }, _meta: appOnly
}, ({ provider, address, username }) => respond(async () => {
  let verifiedAddress = address
  const session = await adapter(provider).login(address, username, root => {
    verifiedAddress = root
    return passwordPrompt(root, username)
  })
  await store.upsert({ provider, username, address: verifiedAddress, session })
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
  const entry = monitors.get(account.id)
  if (!entry) throw new MonitorError('expired')
  const snapshot = await entry.monitor.read()
  if (!snapshot.quotas.data?.some(q => q.id === id)) throw new MonitorError('invalid')
  await store.setGroup(account.id, id)
  entry.account = { ...account, group: id }
  return state()
}))

registerAppTool(server, 'disconnect_account', {
  title: '清除本机会话', inputSchema: { id: accountIdField.optional(), all: z.boolean().optional() },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }, _meta: appOnly
}, ({ id, all }) => respond(async () => {
  const next = await store.remove(all || !id ? undefined : id)
  pruneMonitors(next.accounts)
  if (!next.activeId) return { sources }
  return state(false, 0)
}))
void server.connect(new StdioServerTransport())
