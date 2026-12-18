import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { expect, test } from 'vitest'
import { limiting, Monitor, MonitorError, quotaPace } from '../src/core'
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
    .toMatchObject({ requests:13100, totalTokens:2900000, approximateTokens:true, approximateRequests:true })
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
test('personal cards preserve precision, share a fetch, handle missing costs and isolate outages', async () => {
  const urls: URL[] = []
  let mode = 'normal'
  const server = createServer((req,res) => {
    const url = new URL(req.url!, 'http://localhost')
    urls.push(url)
    const card = url.searchParams.get('card')
    const bucket = '2026-12-18T02:15:00Z'
    if ((mode === 'busy' && card === 'health') || (mode === 'mixed' && !card)) { res.writeHead(429).end(); return }
    const data = card === 'health' ? { health:{
      totalRequests:1650, successRequests:1643, failedRequests:0, cancelledRequests:5, incompleteRequests:1,
      callerErrorRequests:0, successRate:1, completionRate:1643/1650, points:[{bucket,totalRequests:28}]
    }} : card === 'cost' ? { cost:{
      totalTokens:146842963, inputTokens:146436210, outputTokens:406753, cachedTokens:143179161,
      estimatedCost:'147.6290158', coverage:{known:1643,unknown:mode==='partial'?1:0,partial:0},
      costs: mode==='mixed' ? [{currency:'EUR'}] : [{currency:'USD'}],
      cacheSavings:'1609.362604', points:[{bucket,totalTokens:2656284,inputTokens:2649505,cachedTokens:2587222,estimatedCost:'1.7528472'}]
    }} : card === 'performance' ? {performance:{latencyP95Ms:20742.9,latencyCoverage:0.995}}
      : url.pathname.endsWith('diagnostics') ? { dimension:'model', items:[{name:'model-a',key:'private',requestCount:5,
        successCount:4,requestShare:1,estimatedCost:'1.2',costIncomplete:false,totalTokens:42,errorCount:0,nonCompletionCount:1,retryCount:0}] }
      : {totalCostUsd:'148',totalRequests:'1.6K',totalTokens:'146.8M'}
    res.end(JSON.stringify({code:200,data}))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  try {
    const root = 'http://127.0.0.1:'+(server.address() as AddressInfo).port
    const api = proxy.connect(JSON.stringify({root,cookie:'cpr_admin_session=test',expiresAt:'2099-01-01T00:00:00Z'}))
    const monitor = new Monitor(api)
    const now = Date.parse('2026-12-18T12:07:22.654Z')
    const s = await monitor.read(true,now,undefined,'usage')
    expect(urls.map(u=>u.searchParams.get('card')).sort()).toEqual(['cost','health'])
    expect(urls.every(u=>u.searchParams.get('personal')==='true' && u.searchParams.get('startTime')==='2026-12-17T16:00:00.000Z')).toBe(true)
    expect(s.usage.data).toMatchObject({totalTokens:146842963,requests:1650,actualCost:147.6290158,cacheSavings:1609.362604,cacheRate:143179161/146436210})
    expect(s.health?.data).toMatchObject({successRequests:1643,completionRate:1643/1650,successRate:1})
    expect(s.usage.data?.points?.[0].bucket).toBe(s.health?.data?.points?.[0].bucket)
    mode='partial'
    expect((await monitor.read(true,now+1,undefined,'usage')).usage.data).toMatchObject({totalTokens:146842963,actualCost:148})
    mode='busy'
    const stale = await monitor.read(true,now+2,undefined,'usage')
    expect(stale.health).toMatchObject({at:now+1,error:'busy',data:{successRequests:1643}})
    expect(stale.usage).toMatchObject({at:now+2,error:null})
    mode='mixed'
    const mixed = await monitor.read(true,now+3,undefined,'usage')
    expect(mixed.usage.data).toMatchObject({totalTokens:146842963,actualCost:null,cacheSavings:null,costError:'busy'})
    expect(mixed.usage.data?.points?.[0].estimatedCost).toBeNull()
    mode='normal'
    expect(await api.getDetail!(new Date(now),'performance')).toMatchObject({performance:{latencyP95Ms:20742.9}})
    expect(urls.at(-1)?.searchParams.get('metric')).toBe('total')
    const models = await api.getDetail!(new Date(now),'model')
    expect(models.items?.[0].name).toBe('model-a')
    expect(models.items?.[0]).not.toHaveProperty('key')
    expect((await api.getDetail!(new Date(now),'lastHour')).lastHour).toMatchObject({requests:1650,totalTokens:146842963})
    expect(urls.slice(-2).every(u=>u.searchParams.get('startTime')==='2026-12-18T11:07:22.654Z')).toBe(true)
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

test('quotaPace computes elapsed cycle progress, linear exhaustion forecast and edge cases', () => {
  const weekReset = '2026-12-21T00:00:00+08:00'
  const weekStart = Date.parse('2026-12-14T00:00:00+08:00')
  const dayMs = 86400000
  const wed = weekStart + 3 * dayMs

  // Weekly healthy pace -> sufficient
  const weeklySafe = quotaPace({ period: 'weekly', used: 40, limit: 200, resetsAt: weekReset }, wed)
  expect(weeklySafe?.elapsedRatio).toBeCloseTo(3 / 7, 6)
  expect(weeklySafe?.forecast).toEqual({ kind: 'sufficient' })

  // Weekly zero usage after cold start -> sufficient
  const weeklyZero = quotaPace({ period: 'weekly', used: 0, limit: 200, resetsAt: weekReset }, wed)
  expect(weeklyZero?.forecast).toEqual({ kind: 'sufficient' })

  // Weekly over pace -> exact exhaustion date (3d / 0.6 = 5d from start)
  const weeklyFast = quotaPace({ period: 'weekly', used: 120, limit: 200, resetsAt: weekReset }, wed)
  expect(weeklyFast?.forecast).toEqual({ kind: 'exhaust', at: weekStart + 5 * dayMs })

  // Weekly cold start (< 6h) -> shows elapsed line, suppresses forecast
  const weeklyCold = quotaPace({ period: 'weekly', used: 20, limit: 200, resetsAt: weekReset }, weekStart + 5 * 3600000)
  expect(weeklyCold?.elapsedRatio).toBeCloseTo(5 / 168, 6)
  expect(weeklyCold?.forecast).toBeNull()

  // Daily over pace, healthy pace and cold start (< 1h)
  const dayReset = '2026-12-15T00:00:00+08:00'
  const dayStart = Date.parse('2026-12-14T00:00:00+08:00')
  const dailyFast = quotaPace({ period: 'daily', used: 25, limit: 50, resetsAt: dayReset }, dayStart + 6 * 3600000)
  expect(dailyFast?.elapsedRatio).toBeCloseTo(0.25, 6)
  expect(dailyFast?.forecast).toEqual({ kind: 'exhaust', at: dayStart + 12 * 3600000 })
  expect(quotaPace({ period: 'daily', used: 10, limit: 50, resetsAt: dayReset }, dayStart + 6 * 3600000)?.forecast)
    .toEqual({ kind: 'sufficient' })
  expect(quotaPace({ period: 'daily', used: 10, limit: 50, resetsAt: dayReset }, dayStart + 30 * 60000)?.forecast)
    .toBeNull()

  // Exhausted / over-limit keeps elapsed marker but omits forecast
  const exhausted = quotaPace({ period: 'weekly', used: 200, limit: 200, resetsAt: weekReset }, wed)
  expect(exhausted?.elapsedRatio).toBeCloseTo(3 / 7, 6)
  expect(exhausted?.forecast).toBeNull()

  // Exhaustion within 60s of reset is treated as sufficient
  const nearReset = quotaPace({ period: 'daily', used: 12.001, limit: 24, resetsAt: dayReset }, dayStart + 12 * 3600000)
  expect(nearReset?.forecast).toEqual({ kind: 'sufficient' })

  // Stale sample whose projected exhaustion is already in the past does not return a past time
  const stalePast = quotaPace(
    { period: 'daily', used: 49.9, limit: 50, resetsAt: dayReset },
    dayStart + 10 * 3600000,
    dayStart + 11 * 3600000
  )
  expect(stalePast?.forecast).toBeNull()

  // Monthly uses exact Beijing calendar month duration (Feb 2026 = 28d)
  const febReset = '2026-03-01T00:00:00+08:00'
  const febMid = Date.parse('2026-02-15T00:00:00+08:00')
  const monthly = quotaPace({ period: 'monthly', used: 10, limit: 100, resetsAt: febReset }, febMid)
  expect(monthly?.elapsedRatio).toBeCloseTo(14 / 28, 6)
  expect(monthly?.forecast).toEqual({ kind: 'sufficient' })

  // Unsupported / invalid / past-reset windows return null
  expect(quotaPace({ period: 'weekly', used: 10, limit: 100, resetsAt: null }, wed)).toBeNull()
  expect(quotaPace({ period: 'total', used: 10, limit: 100, resetsAt: weekReset }, wed)).toBeNull()
  expect(quotaPace({ period: 'weekly', used: 10, limit: 100, resetsAt: weekReset }, Date.parse(weekReset))).toBeNull()
  expect(quotaPace({ period: 'weekly', used: 10, limit: 100, resetsAt: weekReset }, weekStart - 1000)).toBeNull()

  // Day-step mode on weekly: 1-based elapsedDays/7, no cold-start blackout, and daily fallback to realtime
  const day1Morning = quotaPace({ period: 'weekly', used: 20, limit: 200, resetsAt: weekReset }, weekStart + 2 * 3600000, weekStart + 2 * 3600000, 'day')
  expect(day1Morning).toMatchObject({ mode: 'day', elapsedDays: 1, totalDays: 7, forecast: { kind: 'sufficient' } })
  expect(day1Morning?.elapsedRatio).toBeCloseTo(1 / 7, 6)

  const day1Half = quotaPace({ period: 'weekly', used: 100, limit: 200, resetsAt: weekReset }, weekStart + 2 * 3600000, weekStart + 2 * 3600000, 'day')
  expect(day1Half?.forecast).toEqual({ kind: 'exhaust', at: weekStart + dayMs })

  // Day 3 (+2d 10h): realtime is 34.5% -> 40% exhausts; day mode is 3/7 (42.9%) -> 40% is sufficient
  const day3 = weekStart + 2 * dayMs + 10 * 3600000
  expect(quotaPace({ period: 'weekly', used: 80, limit: 200, resetsAt: weekReset }, day3, day3, 'realtime')?.forecast?.kind).toBe('exhaust')
  expect(quotaPace({ period: 'weekly', used: 80, limit: 200, resetsAt: weekReset }, day3, day3, 'day'))
    .toMatchObject({ mode: 'day', elapsedDays: 3, totalDays: 7, forecast: { kind: 'sufficient' } })
  expect(quotaPace({ period: 'weekly', used: 120, limit: 200, resetsAt: weekReset }, day3, day3, 'day')?.forecast)
    .toEqual({ kind: 'exhaust', at: weekStart + 4 * dayMs })

  // Day 7 (final day): 7/7 = 100%, remaining quota is sufficient for today
  const day7 = weekStart + 6 * dayMs + 12 * 3600000
  expect(quotaPace({ period: 'weekly', used: 199, limit: 200, resetsAt: weekReset }, day7, day7, 'day'))
    .toMatchObject({ mode: 'day', elapsedDays: 7, totalDays: 7, elapsedRatio: 1, forecast: { kind: 'sufficient' } })

  // Day mode on monthly uses exact month days (Feb 2026 = 28d -> Feb 15 is day 15/28)
  const monthlyDay = quotaPace({ period: 'monthly', used: 10, limit: 100, resetsAt: febReset }, febMid, febMid, 'day')
  expect(monthlyDay).toMatchObject({ mode: 'day', elapsedDays: 15, totalDays: 28, forecast: { kind: 'sufficient' } })

  // Daily window always falls back to realtime even when mode='day' is requested
  const dailyFallback = quotaPace({ period: 'daily', used: 25, limit: 50, resetsAt: dayReset }, dayStart + 6 * 3600000, dayStart + 6 * 3600000, 'day')
  expect(dailyFallback?.mode).toBe('realtime')
  expect(dailyFallback?.elapsedRatio).toBeCloseTo(0.25, 6)
})
