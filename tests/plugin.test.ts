import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { test, expect, onTestFinished } from 'vitest'
import { AccountStore, accountId } from '../src/accounts'
import { seal, unseal } from '../src/windows'

const githubActions = process.env.GITHUB_ACTIONS === 'true'
const mac = process.platform === 'darwin'
const supported = mac || process.platform === 'win32'

// Each DPAPI call starts a fresh PowerShell process. Allow up to 30s per
// server-side launch on Windows runners, plus time for fixture I/O and MCP.
const windowsActions = githubActions && process.platform === 'win32'
const sessionTimeout = windowsActions ? 120_000 : githubActions ? 60_000 : 20_000
const multiAccountTimeout = windowsActions ? 240_000 : githubActions ? 90_000 : 25_000
// Credential recovery needs 12 server-side launches across the test, including
// three in one MCP request when a renewed session is rejected (unseal, seal, forget).
const credentialsTimeout = windowsActions ? 420_000 : multiAccountTimeout
const credentialsRequestOptions = windowsActions ? { timeout:120_000 } : undefined

function fixture() {
  const root = resolve('artifacts/fixture-' + randomUUID())
  const dir = mac ? join(root, 'Library', 'Application Support', 'CodexUsageMonitor') : join(root, 'CodexUsageMonitor')
  if (mac) {
    // Limit cleanup to this test's randomly named store, even when run outside CI.
    const account = createHash('sha256').update(dir).digest('hex')
    onTestFinished(() => {
      execFileSync('/usr/bin/security', ['delete-generic-password', '-s', 'CodexUsageMonitor', '-a', account], { stdio:'ignore' })
    })
  }
  const server = resolve('plugins/usage-monitor/server.cjs')
  // Isolate the Node account store without changing HOME for macOS security.
  const transport = () => new StdioClientTransport({
    command:process.execPath,
    args:mac
      ? ['-e', 'require("node:os").homedir = () => process.argv[2]; require(process.argv[1])', server, root]
      : [server],
    env:mac ? undefined : { LOCALAPPDATA:root, SystemRoot:process.env.SystemRoot! }
  })
  return { dir, transport, store:new AccountStore(dir) }
}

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
      env:{ HOME:join(tmpdir(),randomUUID()), LOCALAPPDATA:join(tmpdir(),randomUUID()) }
    }))
    const { tools } = await client.listTools()
    const show = tools.find(t => t.name === 'show_monitor')
    expect(show?._meta?.['openai/ui']).toMatchObject({entrypoints:[{type:'global'},{type:'thread'}]})
    expect(show?._meta?.ui).toMatchObject({resourceUri:'ui://usage-monitor/today.html'})
    const opened = await client.callTool({name:'show_monitor',arguments:{}})
    expect(opened.isError).not.toBe(true)
    const internal = ['read_monitor', 'connect_account', 'switch_account', 'select_group', 'disconnect_account']
    const queries = ['list_accounts', 'get_today_usage', 'get_quotas']
    expect(tools.map(t => t.name).sort()).toEqual([...internal, ...queries, 'show_monitor', 'set_active_account'].sort())
    for (const t of tools.filter(t => internal.includes(t.name))) {
      expect(t._meta?.ui).toMatchObject({ visibility:['app'] })
    }
    for (const t of tools.filter(t => queries.includes(t.name) || t.name === 'set_active_account')) {
      expect(t._meta?.ui).toBeUndefined()
      expect(t.annotations?.readOnlyHint).toBe(queries.includes(t.name))
    }
    for (const t of tools) expect(JSON.stringify(t.inputSchema)).not.toContain('password')
    const list = await client.callTool({ name:'list_accounts', arguments:{} })
    expect(list.structuredContent).toEqual({ activeId:null, accounts:[] })
    for (const name of ['get_today_usage', 'get_quotas']) {
      const empty = await client.callTool({ name, arguments:{} })
      expect(empty).toMatchObject({ isError:true, structuredContent:{error:'not_signed_in'} })
    }
    expect((await client.callTool({ name:'set_active_account', arguments:{accountId:'invalid'} })).isError).toBe(true)
    const { contents } = await client.readResource({uri:'ui://usage-monitor/today.html'})
    expect(contents[0].mimeType).toContain('text/html')
    expect('text' in contents[0] && contents[0].text).toContain('今日用量')
    const initial = await client.callTool({name:'read_monitor',arguments:{}})
    expect(initial._meta?.panel).toEqual({ sources:[{id:'codex-proxy-rs',name:'Codex Proxy RS'}] })
    expect(initial.content).toEqual([])
  } finally { await client.close() }
},15000)

test.runIf(supported)('packaged server restores encrypted session, changes groups and signs out', async () => {
  const { dir, transport, store } = fixture()
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  let summaryCalls = 0
  let expired = false
  let busy = false
  const http = createServer(async (req,res) => {
    if (expired) {
      res.writeHead(401).end('{}')
      return
    }
    if (req.url?.includes('overview')) await delayed
    if (req.url?.includes('summary')) summaryCalls++
    if (busy && req.url?.includes('summary')) {
      res.writeHead(429).end('{}')
      return
    }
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
    await client.connect(transport())
    const partial = await client.callTool({name:'read_monitor',arguments:{remaining:0}})
    expect(partial._meta?.panel).toMatchObject({snapshot:{pending:expect.arrayContaining(['rate'])}})
    release()
    const read = await client.callTool({name:'read_monitor',arguments:{}})
    expect(read._meta?.panel).toMatchObject({snapshot:{usage:{data:{totalTokens:2900000,actualCost:4.13,cacheRate:.86}}}})
    expect(JSON.stringify(read)).not.toContain('cpr_admin_session')
    expect(read.content).toEqual([])
    expect(summaryCalls).toBe(1)
    const current = await client.callTool({name:'get_today_usage',arguments:{}})
    const before = current.structuredContent as { usageAt:number }
    expect(before).toMatchObject({ actualCost:4.13, usageAt:expect.any(Number), usageError:null })
    busy = true
    const stale = await client.callTool({name:'get_today_usage',arguments:{force:true}})
    expect(stale.structuredContent).toMatchObject({
      actualCost:4.13, usageAt:before.usageAt, usageError:'busy',
      cacheRate:.86, cacheRateError:null
    })
    expect(summaryCalls).toBe(2)
    busy = false
    const account = (await store.read())!
    expect(await store.readSnapshot(account)).toMatchObject({usage:{data:{requests:42}}})
    expect(await store.readSnapshot({...account,username:'another'})).toBeUndefined()
    expect(await store.readSnapshot({...account,session:'another'})).toBeUndefined()
    const cache = await readFile(join(dir, `snapshot-${account.id}.dat`))
    expect(cache.includes('totalTokens')).toBe(false)
    const invalid = await client.callTool({name:'read_monitor',arguments:{remaining:5}})
    expect(invalid.isError).toBe(true)
    await client.callTool({name:'select_group',arguments:{id:'two'}})
    expect((await store.read())?.group).toBe('two')
    const reopened = new Client({ name:'reopen-test', version:'1' })
    try {
      await reopened.connect(transport())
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
}, sessionTimeout)

test.runIf(supported)('remembered credentials restore only the expired account and stop on rejection or opt-out', async () => {
  const { dir, transport, store } = fixture()
  const password = '  模拟密码-' + randomUUID() + '  '
  const expiresAt = '2099-01-01T00:00:00Z'
  let logins = 0
  let loginStatus = 200
  let cookie = ''
  let forgetBeforeReply = false
  let rejectNewSession = false
  const http = createServer(async (req, res) => {
    if (req.url === '/api/admin/auth/login') {
      logins++
      let body = ''
      for await (const chunk of req) body += chunk
      const input = JSON.parse(body)
      if (req.method !== 'POST' || input.username !== 'demo' || input.password !== password) {
        res.writeHead(401).end('{}')
        return
      }
      if (loginStatus !== 200) {
        res.writeHead(loginStatus).end('{}')
        return
      }
      cookie = 'cpr_admin_session=' + randomUUID()
      res.setHeader('Set-Cookie', cookie + '; HttpOnly')
      res.end(JSON.stringify({ code: 200, data: { expiresAt } }))
      return
    }
    if (forgetBeforeReply) {
      forgetBeforeReply = false
      await store.updateLogin((await store.read())!.id, { forget:true })
    }
    if (rejectNewSession || req.headers.cookie !== cookie) {
      res.writeHead(401).end('{}')
      return
    }
    const data = req.url?.includes('groups') ? [{ id:'team', name:'team', enabled:true }]
      : req.url?.includes('summary') ? { totalCostUsd:1, totalTokens:123, totalRequests:4 }
      : { cost:{ cachedTokenRate:.5 } }
    res.end(JSON.stringify({ code:200, data }))
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const client = new Client({ name:'auto-login', version:'1' })
  try {
    const address = 'http://127.0.0.1:' + (http.address() as AddressInfo).port
    const provider = 'codex-proxy-rs'
    const id = accountId(provider, address, 'demo')
    const session = JSON.stringify({ root:address, cookie:'cpr_admin_session=old', expiresAt:'2000-01-01T00:00:00Z' })
    const saved = { provider, address, username:'demo', session, password, group:'team' }
    await store.upsert(saved)
    await store.upsert({ provider, address, username:'other', session })
    expect(await readFile(join(dir, 'account.dat'), 'utf8')).not.toContain(password)
    await client.connect(transport())
    const call = async (name: string, args = {}) => {
      const result = await client.callTool({ name, arguments:args }, undefined, credentialsRequestOptions)
      expect(JSON.stringify(result)).not.toContain(password)
      expect(JSON.stringify(result)).not.toMatch(/cpr_admin_session|"password"/)
      return result
    }
    const quotas = await call('get_quotas', { allAccounts:true })
    expect(quotas.structuredContent).toMatchObject({ accounts:[
      { accountId:id, selectedGroupId:'team', error:null }, { error:'expired' }
    ] })
    expect(logins).toBe(1)
    expect((await store.read())?.username).toBe('other')
    const restored = (await store.readState()).accounts.find(a => a.id === id)!
    expect(JSON.parse(restored.session).cookie).toBe(cookie)
    expect(restored.group).toBe('team')
    await call('set_active_account', { accountId:id })
    cookie = ''
    let refreshed = await call('read_monitor', { force:true, remaining:0 })
    for (let i = 0; i < 3; i++) {
      const panel = refreshed._meta?.panel as { snapshot?: { pending?: string[] } }
      if (!panel.snapshot?.pending?.length) break
      refreshed = await call('read_monitor', { remaining:panel.snapshot.pending.length })
    }
    expect(refreshed._meta?.panel).toMatchObject({
      account:{ autoLogin:true, group:'team' }, snapshot:{ usage:{ data:{ totalTokens:123 } } }
    })
    expect(logins).toBe(2)
    for (const args of [{ forgetOnly:true }, { id, all:true, forgetOnly:true }]) {
      expect((await call('disconnect_account', args))._meta?.panel).toMatchObject({ error:'invalid' })
    }
    const forgotten = await call('disconnect_account', { id, forgetOnly:true })
    expect(forgotten._meta?.panel).toMatchObject({ account:{ autoLogin:false }, snapshot:{ usage:{ data:{ requests:4 } } } })
    expect((await store.read())?.password).toBeUndefined()
    cookie = ''
    expect((await call('get_today_usage', { force:true })).structuredContent).toEqual({ error:'expired' })
    expect(logins).toBe(2)

    await store.upsert(saved)
    loginStatus = 429
    expect((await call('get_today_usage')).structuredContent).toEqual({ error:'busy' })
    expect((await store.read())?.password).toBe(password)
    loginStatus = 401
    expect((await call('read_monitor'))._meta?.panel).toMatchObject({ account:{ autoLogin:false }, error:'expired' })
    expect((await store.read())?.password).toBeUndefined()
    expect((await call('get_today_usage')).structuredContent).toEqual({ error:'expired' })
    expect(logins).toBe(4)

    // Another panel forgets the password before the expired request completes.
    await store.upsert({ ...saved, session:restored.session })
    loginStatus = 200
    forgetBeforeReply = true
    expect((await call('get_quotas')).structuredContent).toMatchObject({ error:'expired' })
    expect(forgetBeforeReply).toBe(false)
    expect(logins).toBe(4)

    // A successful login followed by another 401 must not start a retry loop.
    await store.upsert(saved)
    rejectNewSession = true
    expect((await call('read_monitor', { remaining:0 }))._meta?.panel)
      .toMatchObject({ account:{ autoLogin:false }, error:'expired' })
    expect((await call('read_monitor'))._meta?.panel).toMatchObject({ error:'expired' })
    expect(logins).toBe(5)
    await store.upsert(saved)
    await call('disconnect_account', { all:true })
    expect((await store.readState()).accounts).toEqual([])
  } finally {
    await client.close()
    http.close()
  }
}, credentialsTimeout)

test.runIf(supported)('multi-account switching, global sync, legacy migration, isolated caches and concurrent updates', async () => {
  const { dir:storeDir, transport, store } = fixture()
  let expiredCookie = ''
  const requests: string[] = []
  const http = createServer((req, res) => {
    requests.push(req.url!.split('?')[0])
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
    const groups = isAlice ? [
      { id:'a1', name:'开发', enabled:true, dailyLimitUsd:10, dailyUsedUsd:1, weeklyLimitUsd:30, weeklyUsedUsd:31 },
      { id:'a2', name:'不限额', enabled:true }
    ] : ['b1', 'b2'].map(id => ({ id, name: id, enabled: true, dailyLimitUsd: 10, dailyUsedUsd: 1 }))
    const totalRequests = isAlice ? 10 : 50
    const totalTokens = isAlice ? 100000 : 500000
    const data = req.url?.includes('groups') ? groups
      : req.url?.includes('card=health') ? { health:{ totalRequests, successRequests:totalRequests-1,
        failedRequests:0, cancelledRequests:1, incompleteRequests:0, callerErrorRequests:0, successRate:1, completionRate:(totalRequests-1)/totalRequests } }
      : req.url?.includes('card=cost') ? { cost:{ totalTokens, inputTokens:totalTokens - 100, outputTokens:100, cachedTokens:isAlice ? 49950 : 449910,
        estimatedCost:isAlice ? '1.25' : '9.50', cachedTokenRate:isAlice ? .5 : .9, points:[] } }
      : req.url?.includes('card=performance') ? { performance:{latencyP50Ms:4388,latencyP95Ms:20742.9} }
      : req.url?.includes('dimension=model') ? { dimension:'model', items:[] } : {}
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

    const alice = {
      provider: 'codex-proxy-rs', username: 'alice', address, session: aliceSession, group: 'a2'
    }
    if (mac) await store.save(alice)
    else {
      // Simulate legacy Windows v1 single-account file written before multi-account upgrade.
      const { mkdir, writeFile } = await import('node:fs/promises')
      await mkdir(storeDir, { recursive: true })
      await writeFile(join(storeDir, 'account.dat'), await seal(JSON.stringify(alice)))
    }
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

    await clientA.connect(transport())
    await clientB.connect(transport())

    const call = (name: string, args = {}) => clientA.callTool({ name, arguments:args })
    const list = await call('list_accounts')
    expect(list.structuredContent).toEqual({ activeId:bobId, accounts:[
      { id:aliceId, username:'alice' }, { id:bobId, username:'bob' }
    ] })
    const missing = '0000000000000000'
    expect((await call('set_active_account', { accountId:missing })).isError).toBe(true)
    expect((await call('get_today_usage', { accountId:missing })).isError).toBe(true)
    expect((await call('get_quotas', { accountId:aliceId, allAccounts:true })).isError).toBe(true)
    expect(requests).toEqual([])
    const usage = await call('get_today_usage')
    expect(usage.structuredContent).toMatchObject({
      accountId:bobId, totalTokens:500000, requests:50, successRequests:49, inputTokens:499900, actualCost:9.5, currency:'USD', cacheRate:.9
    })
    expect(usage.structuredContent).not.toHaveProperty('points')
    expect(usage.content).toEqual([{ type:'text', text:JSON.stringify(usage.structuredContent) }])
    expect(requests).toHaveLength(2)
    const quotas = await call('get_quotas', { allAccounts:true })
    expect(requests.slice(2)).toEqual(['/api/profile/groups', '/api/profile/groups'])
    expect(quotas.structuredContent).toMatchObject({ accounts:[
      { accountId:aliceId, selectedGroupId:'a1', groups:[
        { id:'a1', limitingPeriod:'weekly', windows:[{remaining:9}, {remaining:0}] },
        { id:'a2', unlimited:true, windows:[] }
      ] },
      { accountId:bobId, selectedGroupId:'b2' }
    ] })
    const single = await call('get_quotas', { accountId:aliceId })
    expect(single.structuredContent).toMatchObject({ accounts:[{ accountId:aliceId }] })
    for (const response of [list, usage, quotas, single]) {
      expect(JSON.stringify(response)).not.toMatch(/127\.0\.0\.1|cpr_admin_session|expiresAt|session|address/)
    }
    expect((await store.read())?.id).toBe(bobId)

    // Panel A reuses the active account's data from the chat tools.
    const bobRead = await clientA.callTool({ name: 'read_monitor', arguments: {} })
    expect(requests).toHaveLength(4)
    expect(bobRead._meta?.panel).toMatchObject({
      account: { id: bobId, username: 'bob', group: 'b2' },
      accounts: [{ id: aliceId, username: 'alice' }, { id: bobId, username: 'bob' }],
      snapshot: { usage: { data: { actualCost: 9.5, requests: 50 } } }
    })
    expect(JSON.stringify(bobRead)).not.toContain('cpr_admin_session')
    const performance = await call('get_today_usage', {detail:'performance'})
    expect(performance.structuredContent).toMatchObject({detail:{accountId:bobId,performance:{latencyP95Ms:20742.9}}})
    const models = await call('read_monitor', {detail:'model'})
    expect(models.content).toEqual([])
    expect(models._meta?.detail).toMatchObject({accountId:bobId,items:[]})
    expect((await call('get_today_usage',{detail:'unsupported'})).isError).toBe(true)

    // A switch from chat is visible to both panels.
    const switched = await call('set_active_account', { accountId:aliceId })
    expect(switched.structuredContent).toEqual({ activeId:aliceId })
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
    const partial = await call('get_quotas', { allAccounts:true, force:true })
    expect(partial).toMatchObject({ isError:false, structuredContent:{ accounts:[
      { accountId:aliceId, selectedGroupId:'a1', error:null },
      { accountId:bobId, groups:null, error:'expired' }
    ] } })
    expect((await call('get_today_usage')).isError).toBe(true)
    expect((await call('get_today_usage', { accountId:aliceId })).structuredContent)
      .toMatchObject({ accountId:aliceId, requests:10, cacheRate:.5 })
    expect((await store.read())?.id).toBe(bobId)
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
}, multiAccountTimeout)
