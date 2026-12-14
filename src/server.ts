import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import { z } from 'zod'
import { Monitor, MonitorError, problemOf } from './core'
import { providers } from './providers'
import { AccountStore, passwordPrompt, type Account } from './windows'
import type { PanelState } from './panel'

const server = new McpServer({ name: 'usage-monitor', version: '1.1.2' })
const uri = 'ui://usage-monitor/today.html'
const html = readFileSync(join(__dirname, 'panel.html'), 'utf8')
const store = new AccountStore()
const sources = Array.from(providers, ([id, p]) => ({ id, name: p.name }))
let active: { account: Account, monitor: Monitor, savedAt: number } | undefined
function adapter(id: string) {
  const provider = providers.get(id)
  if (!provider) throw new MonitorError('invalid')
  return provider
}

async function state(force = false, remaining?: number): Promise<PanelState> {
  const account = await store.read()
  if (!account) {
    active = undefined
    return { sources }
  }
  const { username, address, provider, group } = account
  const base = { sources, account: { username, address, provider, group } }
  try {
    if (account !== active?.account) {
      const source = adapter(provider).connect(account.session)
      const cached = await store.readSnapshot(account)
      active = { account, monitor: new Monitor(source, cached), savedAt: 0 }
    }
    const current = active
    const snapshot = await current.monitor.read(force, Date.now(), remaining)
    const newest = Math.max(snapshot.usage.at ?? 0, snapshot.quotas.at ?? 0, snapshot.rate?.at ?? 0)
    if (!snapshot.pending && current === active && newest > current.savedAt) {
      await store.saveSnapshot(account, snapshot).then(() => { current.savedAt = newest })
        .catch(() => console.error('[usage-monitor] cache write failed'))
    }
    return { ...base, snapshot }
  } catch (e) {
    const error = problemOf(e)
    if (error === 'expired') await store.clearSnapshot()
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
registerAppTool(server, 'connect_account', {
  title: '打开本机密码框并登录', inputSchema: { provider: field, address: field, username: field },
  annotations: { readOnlyHint: false, destructiveHint: false }, _meta: appOnly
}, ({ provider, address, username }) => respond(async () => {
  const session = await adapter(provider).login(address, username, root => passwordPrompt(root, username))
  await store.save({ provider, username, address, session })
  return state(false, 0)
}))

registerAppTool(server, 'select_group', {
  title: '选择分组', inputSchema: { id: field },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false }, _meta: appOnly
}, ({ id }) => respond(async () => {
  const account = await store.read()
  if (!account || !active || account !== active.account) throw new MonitorError('expired')
  const snapshot = await active.monitor.read()
  if (!snapshot.quotas.data?.some(q => q.id === id)) throw new MonitorError('invalid')
  const changed = { ...account, group: id }
  await store.save(changed)
  active = { ...active, account: changed }
  return state()
}))

registerAppTool(server, 'disconnect_account', {
  title: '清除本机会话', inputSchema: {},
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false }, _meta: appOnly
}, () => respond(async () => {
  await store.save()
  active = undefined
  return { sources }
}))
void server.connect(new StdioServerTransport())
