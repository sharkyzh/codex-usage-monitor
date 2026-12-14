import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { test, expect } from 'vitest'
import { AccountStore, seal, unseal } from '../src/windows'

test.runIf(process.platform === 'win32')('current user DPAPI round-trip', async () => {
  const sample = '模拟会话/fixture-123'
  const cipher = await seal(sample)
  expect(cipher).not.toContain('fixture')
  expect(await unseal(cipher)).toBe(sample)
}, 15000)

test('packaged server opens globally and in threads, protects app tools and launches signed out', async () => {
  const json = async (path: string) => JSON.parse(await readFile(path,'utf8'))
  const listing = (await json('.agents/plugins/marketplace.json')).plugins[0]
  const root = resolve(listing.source.path)
  const manifest = await json(join(root,'.codex-plugin/plugin.json'))
  expect(manifest.name).toBe(listing.name)
  const spec = (await json(join(root,manifest.mcpServers))).mcpServers[listing.name]
  const client = new Client({ name:'fixture',version:'1' })
  try {
    await client.connect(new StdioClientTransport({
      command:spec.command, cwd:resolve(root,spec.cwd), args:spec.args,
      env:{ LOCALAPPDATA:join(tmpdir(),randomUUID()) }
    }))
    const { tools } = await client.listTools()
    const show = tools.find(t => t.name === 'show_monitor')
    expect(show?._meta?.['openai/ui']).toMatchObject({entrypoints:[{type:'global'},{type:'thread'}]})
    expect(show?._meta?.ui).toMatchObject({resourceUri:'ui://usage-monitor/today.html'})
    const opened = await client.callTool({name:'show_monitor',arguments:{}})
    expect(opened.isError).not.toBe(true)
    for (const t of tools.filter(t => t.name !== 'show_monitor')) {
      expect(t._meta?.ui).toMatchObject({ visibility:['app'] })
      expect(JSON.stringify(t.inputSchema)).not.toContain('password')
    }
    const { contents } = await client.readResource({uri:'ui://usage-monitor/today.html'})
    expect(contents[0].mimeType).toContain('text/html')
    expect('text' in contents[0] && contents[0].text).toContain('今日用量')
    const initial = await client.callTool({name:'read_monitor',arguments:{}})
    expect(initial._meta?.panel).toEqual({ sources:[{id:'codex-proxy-rs',name:'Codex Proxy RS'}] })
    expect(initial.content).toEqual([])
  } finally { await client.close() }
},15000)

test.runIf(process.platform === 'win32')('packaged server restores encrypted session, changes groups and signs out', async () => {
  const root = resolve('artifacts/fixture-' + randomUUID())
  const store = new AccountStore(join(root, 'CodexUsageMonitor'))
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  let summaryCalls = 0
  let expired = false
  const http = createServer(async (req,res) => {
    if (expired) {
      res.writeHead(401).end('{}')
      return
    }
    if (req.url?.includes('overview')) await delayed
    if (req.url?.includes('summary')) summaryCalls++
    const groups = ['one','two'].map(id => ({ id, name:id, enabled:true, dailyLimitUsd:10, dailyUsedUsd:1 }))
    const data = req.url?.includes('groups') ? groups : req.url?.includes('summary')
      ? {totalCostUsd:'4.13',totalTokens:'2.9M',totalRequests:42} : {cost:{cachedTokenRate:.86}}
    res.end(JSON.stringify({code:req.headers.cookie === 'cpr_admin_session=fake' ? 200 : 401, data}))
  })
  http.listen(0,'127.0.0.1')
  await once(http,'listening')
  const client = new Client({ name:'session-test', version:'1' })
  try {
    const address = 'http://127.0.0.1:' + (http.address() as AddressInfo).port
    const session = JSON.stringify({root:address,cookie:'cpr_admin_session=fake',expiresAt:'2099-01-01T00:00:00Z'})
    await store.save({provider:'codex-proxy-rs',username:'fixture',address,session})
    await client.connect(new StdioClientTransport({
      command:process.execPath, args:[resolve('plugins/usage-monitor/server.cjs')], env:{
        LOCALAPPDATA:root, SystemRoot:process.env.SystemRoot!
      }
    }))
    const partial = await client.callTool({name:'read_monitor',arguments:{remaining:0}})
    expect(partial._meta?.panel).toMatchObject({snapshot:{pending:expect.arrayContaining(['rate'])}})
    release()
    const read = await client.callTool({name:'read_monitor',arguments:{}})
    expect(read._meta?.panel).toMatchObject({snapshot:{usage:{data:{totalTokens:2900000,actualCost:4.13,cacheRate:.86}}}})
    expect(JSON.stringify(read)).not.toContain('cpr_admin_session')
    expect(read.content).toEqual([])
    expect(summaryCalls).toBe(1)
    const account = (await store.read())!
    expect(await store.readSnapshot(account)).toMatchObject({usage:{data:{requests:42}}})
    expect(await store.readSnapshot({...account,username:'another'})).toBeUndefined()
    expect(await store.readSnapshot({...account,session:'another'})).toBeUndefined()
    const cache = await readFile(join(root, 'CodexUsageMonitor', 'snapshot.dat'))
    expect(cache.includes('totalTokens')).toBe(false)
    const invalid = await client.callTool({name:'read_monitor',arguments:{remaining:4}})
    expect(invalid.isError).toBe(true)
    await client.callTool({name:'select_group',arguments:{id:'two'}})
    expect((await store.read())?.group).toBe('two')
    const reopened = new Client({ name:'reopen-test', version:'1' })
    try {
      await reopened.connect(new StdioClientTransport({
        command:process.execPath, args:[resolve('plugins/usage-monitor/server.cjs')],
        env:{ LOCALAPPDATA:root, SystemRoot:process.env.SystemRoot! }
      }))
      const cached = await reopened.callTool({name:'read_monitor',arguments:{remaining:0}})
      expect(cached._meta?.panel).toMatchObject({account:{group:'two'},snapshot:{
        usage:{data:{requests:42}},pending:expect.arrayContaining(['usage','rate','quotas'])
      }})
      await reopened.callTool({name:'read_monitor',arguments:{}})
      expired = true
      const revoked = await reopened.callTool({name:'read_monitor',arguments:{force:true}})
      expect(revoked._meta?.panel).toMatchObject({error:'expired'})
      expect(await store.readSnapshot(account)).toBeUndefined()
    } finally { await reopened.close() }
    await client.callTool({name:'disconnect_account',arguments:{}})
    expect(await store.read()).toBeUndefined()
    expect(await store.readSnapshot(account)).toBeUndefined()
  } finally {
    release()
    await client.close()
    http.close()
  }
}, 20000)
