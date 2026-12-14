import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { expect, test } from 'vitest'
import { limiting, Monitor, MonitorError } from '../src/core'
import { mapGroups, mapUsage, normalizeRoot, proxy } from '../src/providers/proxy'

const raw = { totalRequests: 7, totalTokens: 33, totalCostUsd: '0.01234' }
const group = { id: 'g2', name: '开发', enabled: true, dailyLimitUsd: 10, dailyUsedUsd: 2,
  weeklyLimitUsd: 100, weeklyUsedUsd: 91 }
test('prefers logical requests and preserves cost, unavailable metrics and zero', () => {
  expect(mapUsage(raw, null)).toMatchObject({ requests:7, totalTokens:33, actualCost:.01234, cacheRate:null })
  expect(mapUsage({ ...raw, logicalRequests:{ requestCount:0, totalTokens:22 } },
    { cost:{ cachedTokenRate:'0.78' } })).toMatchObject({ requests:0, totalTokens:22, cacheRate:.78 })
  expect(() => mapUsage({ ...raw, totalTokens:-1 }, null)).toThrow()
  expect(() => mapUsage({ ...raw, totalCostUsd:null }, null)).toThrow()
  expect(mapUsage(raw, { cost:{ cachedTokenRate:200 } }).cacheRate).toBeNull()
})
test('legacy counts accept K/M/B and require whole safe numbers', () => {
  expect(mapUsage({ ...raw, totalRequests:'13.1K', totalTokens:'2.9m' }, null))
    .toMatchObject({ requests:13100, totalTokens:2900000 })
  expect(mapUsage({ ...raw, totalTokens:'1.001B' }, null).totalTokens).toBe(1001000000)
  for (const value of ['0.0001K','1T','999999999B']) {
    expect(() => mapUsage({ ...raw, totalTokens:value }, null)).toThrow()
  }
  expect(() => mapUsage({ ...raw, logicalRequests:{ requestCount:22, totalTokens:'1K' } },null)).toThrow()
})
test('active string ids, least remaining quota, disabled and unlimited groups', () => {
  const groups = mapGroups([group, { ...group, enabled:false }, { ...group, id:'free', dailyLimitUsd:0, weeklyLimitUsd:null }])
  expect(groups.map(g => g.id)).toEqual(['g2','free'])
  expect(limiting(groups[0])?.period).toBe('daily')
  expect(limiting(groups[1])).toBeUndefined()
  expect(() => mapGroups([{ ...group, dailyUsedUsd:-1 }])).toThrow()
})
test('blocks credentials, remote HTTP and non-root API URLs before requesting password', async () => {
  for (const url of ['https://u:p@example.org','http://example.org','http://localhost.example.org',
    'file:///x','https://example.org/api/v1/','https://example.org/?a=1','https://example.org/#x']) {
    await expect(proxy.login(url, 'test', async () => { throw Error('unexpected prompt') })).rejects.toMatchObject({ problem:'address' })
  }
  expect(normalizeRoot('https://example.org/test/')).toBe('https://example.org/test')
})
test('loopback fixture uses the session cookie and Shanghai boundaries without leaking it to redirects', async () => {
  let mode = 200
  const seen: { url: URL, cookie?: string, body: string }[] = []
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://localhost')
    let body = ''
    for await (const chunk of request) body += chunk
    seen.push({ url, cookie:request.headers.cookie, body })
    let data: unknown
    if (url.pathname === '/api/admin/auth/login') {
      response.setHeader('Set-Cookie', ['other=1', 'cpr_admin_session=fixture; HttpOnly; Path=/'])
      data = { expiresAt:'2099-01-01T00:00:00Z' }
    } else if (url.pathname === '/api/admin/usage/records/summary') data = raw
    else if (url.pathname === '/api/admin/usage/insights/overview') response.statusCode = 404
    else if (url.pathname === '/api/profile/groups') {
      response.statusCode = mode
      if (mode === 302) response.setHeader('Location','/redirect')
      data = [group]
    } else response.statusCode = 404
    response.end(JSON.stringify({ code: '200', data }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
    const session = await proxy.login(address, 'demo', async () => 'fixture-password')
    expect(session).not.toContain('fixture-password')
    expect(JSON.parse(seen[0].body)).toEqual({ username:'demo', password:'fixture-password' })
    const api = proxy.connect(session)
    const usage = await api.getToday(new Date('2026-04-01T16:02:00Z'))
    expect(usage).toMatchObject({ requests:7, cacheRate:null })
    await expect(api.getCacheRate!(new Date('2026-04-01T16:02:00Z'))).rejects.toMatchObject({ problem:'invalid' })
    expect((await api.getQuotas())[0].id).toBe('g2')
    for (const call of seen.slice(1)) expect(call.cookie).toBe('cpr_admin_session=fixture')
    const params = seen.find(s => s.url.pathname.endsWith('summary'))!.url.searchParams
    expect(Object.fromEntries(params)).toEqual({ personal:'true',startTime:'2026-04-01T16:00:00.000Z',endTime:'2026-04-01T16:02:00.000Z' })
    mode = 401
    await expect(api.getQuotas()).rejects.toMatchObject({ problem:'expired' })
    mode = 302
    await expect(api.getQuotas()).rejects.toMatchObject({ problem:'offline' })
    expect(seen.some(s => s.url.pathname === '/redirect')).toBe(false)
  } finally { server.close() }
})
function deferred<T>() {
  let resolve!: (value:T) => void, reject!: (error:Error) => void
  const promise = new Promise<T>((yes,no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

test('progressive reads stream independent results, reuse work and invalidate expired sessions', async () => {
  const rate = deferred<number>()
  const quotas = deferred<ReturnType<typeof mapGroups>>()
  let calls = 0
  const monitor = new Monitor({
    async getToday() { calls++; return mapUsage(raw,null) },
    getCacheRate() { return rate.promise },
    getQuotas() { return quotas.promise }
  })
  const now = Date.parse('2026-12-14T04:00:00Z')
  const first = await monitor.read(true,now,0)
  expect(first.usage.data?.requests).toBe(7)
  expect(first.pending).toEqual(['quotas','rate'])
  const next = monitor.read(false,now,2)
  rate.resolve(0)
  expect(await next).toMatchObject({pending:['quotas'],rate:{data:0},usage:{data:{cacheRate:0}}})
  quotas.reject(new MonitorError('expired'))
  await expect(monitor.read(false,now,1)).rejects.toMatchObject({problem:'expired'})
  expect(calls).toBe(1)
})
test('same-day cached data is immediately visible and never carried over midnight', async () => {
  const at = Date.parse('2026-12-14T15:58:00Z')
  const cached = { usage:{ at, data:mapUsage(raw,null), error:null }, quotas:{ at, data:mapGroups([group]), error:null } }
  const usage = deferred<ReturnType<typeof mapUsage>>()
  const provider = {
    getToday() { return usage.promise },
    async getQuotas() { return [] }
  }
  const monitor = new Monitor(provider,cached)
  const first = await monitor.read(false,at+60000,0)
  expect(first.usage).toEqual(cached.usage)
  expect(first.pending).toContain('usage')
  const tomorrow = await monitor.read(false,at+120000,0)
  expect(tomorrow.usage.data).toBeNull()
  expect(tomorrow.quotas.data).toEqual([])
  usage.reject(new MonitorError('offline'))
  const final = await monitor.read(false,at+120000,1)
  expect(final.pending).toBeUndefined()
  expect(final.usage).toMatchObject({ data:null,error:'offline' })
})
test('single-flight, independent refresh, stale timestamps, midnight and manual refresh', async () => {
  let calls = 0, groups = 0, fail = false
  const monitor = new Monitor({
    async getToday() { calls++; if (fail) throw new MonitorError('offline'); return mapUsage(raw,null) },
    async getQuotas() { groups++; return [] }
  })
  const t = Date.parse('2026-12-14T15:54:00Z')
  await Promise.all([monitor.read(false,t), monitor.read(false,t)])
  await monitor.read(false,t+59000)
  expect([calls,groups]).toEqual([1,1])
  fail = true
  const stale = await monitor.read(false,t+60000)
  expect(stale.usage).toMatchObject({ at:t,error:'offline',data:{ requests:7 } })
  expect([calls,groups]).toEqual([2,1])
  await monitor.read(false,t+300000)
  expect([calls,groups]).toEqual([3,2])
  await monitor.read(true,t+310000)
  expect([calls,groups]).toEqual([4,3])
  const nextDay = await monitor.read(false,t+360000)
  expect(nextDay.usage.data).toBeNull()
})
