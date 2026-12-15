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
import { AccountStore, accountId, seal, unseal } from '../src/windows'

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
    const cache = await readFile(join(root, 'CodexUsageMonitor', `snapshot-${account.id}.dat`))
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

test.runIf(process.platform === 'win32')('multi-account switching, global sync, legacy migration, isolated caches and concurrent updates', async () => {
  const root = resolve('artifacts/multi-' + randomUUID())
  const storeDir = join(root, 'CodexUsageMonitor')
  const store = new AccountStore(storeDir)
  let expiredCookie = ''
  const http = createServer((req, res) => {
    const cookie = req.headers.cookie ?? ''
    if (expiredCookie && cookie === expiredCookie) {
      res.writeHead(401).end('{}')
      return
    }
    const isAlice = cookie === 'cpr_admin_session=alice'
    const isBob = cookie === 'cpr_admin_session=bob'
    if (!isAlice && !isBob) {
      res.writeHead(401).end('{}')
      return
    }
    const groups = (isAlice ? ['a1', 'a2'] : ['b1', 'b2']).map(id => ({ id, name: id, enabled: true, dailyLimitUsd: 10, dailyUsedUsd: 1 }))
    const data = req.url?.includes('groups') ? groups
      : req.url?.includes('summary')
        ? (isAlice ? { totalCostUsd: '1.25', totalTokens: '100K', totalRequests: 10 } : { totalCostUsd: '9.50', totalTokens: '500K', totalRequests: 50 })
        : { cost: { cachedTokenRate: isAlice ? .5 : .9 } }
    res.end(JSON.stringify({ code: 200, data }))
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const clientA = new Client({ name: 'panel-a', version: '1' })
  const clientB = new Client({ name: 'panel-b', version: '1' })
  try {
    const address = 'http://127.0.0.1:' + (http.address() as AddressInfo).port
    const aliceSession = JSON.stringify({ root: address, cookie: 'cpr_admin_session=alice', expiresAt: '2099-01-01T00:00:00Z' })
    const bobSession = JSON.stringify({ root: address, cookie: 'cpr_admin_session=bob', expiresAt: '2099-01-01T00:00:00Z' })

    // Simulate legacy v1 single-account file written before multi-account upgrade.
    const { mkdir, writeFile } = await import('node:fs/promises')
    await mkdir(storeDir, { recursive: true })
    await writeFile(join(storeDir, 'account.dat'), await seal(JSON.stringify({
      provider: 'codex-proxy-rs', username: 'alice', address, session: aliceSession, group: 'a2'
    })))
    const migrated = await store.readState()
    const aliceId = accountId('codex-proxy-rs', address, 'alice')
    const bobId = accountId('codex-proxy-rs', address, 'bob')
    expect(migrated.activeId).toBe(aliceId)
    expect(migrated.accounts).toHaveLength(1)
    expect(migrated.accounts[0].group).toBe('a2')

    // Add second account (becomes active).
    await store.upsert({ provider: 'codex-proxy-rs', username: 'bob', address: address + '/', session: bobSession })
    const afterUpsert = await store.readState()
    expect(afterUpsert.activeId).toBe(bobId)
    expect(afterUpsert.accounts.map(a => a.username)).toEqual(['alice', 'bob'])

    // Concurrent per-account mutations preserve both updates.
    await Promise.all([store.setGroup(aliceId, 'a1'), store.setGroup(bobId, 'b2')])
    const afterConcurrent = await store.readState()
    expect(afterConcurrent.accounts.find(a => a.id === aliceId)?.group).toBe('a1')
    expect(afterConcurrent.accounts.find(a => a.id === bobId)?.group).toBe('b2')

    const spawnEnv = { LOCALAPPDATA: root, SystemRoot: process.env.SystemRoot! }
    await clientA.connect(new StdioClientTransport({
      command: process.execPath, args: [resolve('plugins/usage-monitor/server.cjs')], env: spawnEnv
    }))
    await clientB.connect(new StdioClientTransport({
      command: process.execPath, args: [resolve('plugins/usage-monitor/server.cjs')], env: spawnEnv
    }))

    // Panel A loads bob (active) and saves bob's snapshot.
    const bobRead = await clientA.callTool({ name: 'read_monitor', arguments: {} })
    expect(bobRead._meta?.panel).toMatchObject({
      account: { id: bobId, username: 'bob', group: 'b2' },
      accounts: [{ id: aliceId, username: 'alice' }, { id: bobId, username: 'bob' }],
      snapshot: { usage: { data: { actualCost: 9.5, requests: 50 } } }
    })
    expect(JSON.stringify(bobRead)).not.toContain('cpr_admin_session')

    // Panel A switches globally to alice.
    await clientA.callTool({ name: 'switch_account', arguments: { id: aliceId } })
    const aliceRead = await clientA.callTool({ name: 'read_monitor', arguments: {} })
    expect(aliceRead._meta?.panel).toMatchObject({
      account: { id: aliceId, username: 'alice', group: 'a1' },
      snapshot: { usage: { data: { actualCost: 1.25, requests: 10 } } }
    })

    // Panel B automatically syncs to alice on next read.
    const syncedB = await clientB.callTool({ name: 'read_monitor', arguments: {} })
    expect(syncedB._meta?.panel).toMatchObject({
      account: { id: aliceId, username: 'alice', group: 'a1' },
      snapshot: { usage: { data: { actualCost: 1.25, requests: 10 } } }
    })

    // Switch back to bob from Panel B -> bob's isolated snapshot cache is immediately available.
    const switchedBack = await clientB.callTool({ name: 'switch_account', arguments: { id: bobId } })
    expect(switchedBack._meta?.panel).toMatchObject({
      account: { id: bobId, username: 'bob', group: 'b2' },
      snapshot: { usage: { data: { actualCost: 9.5, requests: 50 } } }
    })

    // Expire bob only -> clears bob's cache, keeps alice's cache and account list intact.
    expiredCookie = 'cpr_admin_session=bob'
    const bobExpired = await clientB.callTool({ name: 'read_monitor', arguments: { force: true } })
    expect(bobExpired._meta?.panel).toMatchObject({
      account: { id: bobId, username: 'bob' },
      accounts: [{ id: aliceId, username: 'alice' }, { id: bobId, username: 'bob' }],
      error: 'expired'
    })
    const allAccounts = (await store.readState()).accounts
    expect(await store.readSnapshot(allAccounts.find(a => a.id === bobId)!)).toBeUndefined()
    expect(await store.readSnapshot(allAccounts.find(a => a.id === aliceId)!)).toMatchObject({ usage: { data: { requests: 10 } } })

    // Remove expired bob -> automatically switches to alice.
    const afterRemoveBob = await clientB.callTool({ name: 'disconnect_account', arguments: { id: bobId } })
    expect(afterRemoveBob._meta?.panel).toMatchObject({
      account: { id: aliceId, username: 'alice' },
      accounts: [{ id: aliceId, username: 'alice' }]
    })

    // Sign out all -> empty signed-out state.
    const afterClearAll = await clientA.callTool({ name: 'disconnect_account', arguments: { all: true } })
    expect(afterClearAll._meta?.panel).toEqual({ sources: [{ id: 'codex-proxy-rs', name: 'Codex Proxy RS' }] })
    expect((await store.readState()).accounts).toEqual([])
  } finally {
    await clientA.close()
    await clientB.close()
    http.close()
  }
}, 25000)
