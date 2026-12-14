import { z } from 'zod'
import { midnight, MonitorError, problemOf, type ProviderDefinition, type QuotaWindow, type Usage } from '../core'

export function normalizeRoot(value: string) {
  let url: URL
  try { url = new URL(value.trim()) }
  catch { throw new MonitorError('address') }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash ||
      /\/api\/v1\/*$/i.test(url.pathname)) throw new MonitorError('address')
  return url.href.replace(/\/+$/, '')
}

const amount = z.union([z.number(), z.string().trim().regex(/^\d+(?:\.\d+)?$/).transform(Number)])
  .pipe(z.number().nonnegative())
const count = amount.pipe(z.int().nonnegative())
const metrics = z.object({ requestCount: count, totalTokens: count })
const summary = z.object({
  logicalRequests: metrics.optional(),
  totalCostUsd: amount
})
// Older instances abbreviate counts. Require whole tokens after expansion.
const legacyCount = z.preprocess(value => {
  if (typeof value !== 'string') return value
  const match = /^(\d+(?:\.\d+)?)([kmb])$/i.exec(value.trim())
  if (!match) return value
  const exponent = ('KMB'.indexOf(match[2].toUpperCase()) + 1) * 3
  return Number(match[1] + 'e' + exponent)
}, count)
const flat = z.object({ totalRequests: legacyCount, totalTokens: legacyCount })
const overview = z.object({ cost: z.object({ cachedTokenRate: amount.pipe(z.number().max(1)).nullish() }) })
const iso = z.iso.datetime({ offset: true })
const group = z.object({
  id: z.string().trim().min(1), name: z.string().trim().min(1), enabled: z.boolean(),
  dailyLimitUsd: amount.nullish(), dailyUsedUsd: amount.nullish(), dailyResetsAt: iso.nullish(),
  weeklyLimitUsd: amount.nullish(), weeklyUsedUsd: amount.nullish(), weeklyResetsAt: iso.nullish()
})
const sessionSchema = z.object({
  root: z.string(), cookie: z.string().regex(/^cpr_admin_session=[^\s;,]+$/), expiresAt: iso
})

export function mapUsage(raw: unknown, extra: unknown): Usage {
  const { logicalRequests, totalCostUsd } = summary.parse(raw)
  const totals = logicalRequests ?? flat.parse(raw)
  return {
    requests: 'requestCount' in totals ? totals.requestCount : totals.totalRequests,
    totalTokens: totals.totalTokens, actualCost: totalCostUsd, currency: 'USD',
    cacheRate: overview.safeParse(extra).data?.cost.cachedTokenRate ?? null
  }
}

export function mapGroups(raw: unknown) {
  return z.array(group).parse(raw).filter(g => g.enabled).map(g => {
    const windows: QuotaWindow[] = []
    for (const period of ['daily', 'weekly'] as const) {
      const limit = g[`${period}LimitUsd` as const]
      if (limit) windows.push({
        period, limit,
        used: g[`${period}UsedUsd` as const] ?? 0,
        resetsAt: g[`${period}ResetsAt` as const] ?? null
      })
    }
    return { id: g.id, name: g.name, windows }
  })
}

async function request(url: string, init: RequestInit) {
  let response: Response
  try {
    response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10000) })
  } catch { throw new MonitorError('offline') }
  const body = await response.json().catch(() => null)
  const code = response.ok ? String(body?.code) : String(response.status)
  if (code === '401') throw new MonitorError('expired')
  if (code === '403') throw new MonitorError('forbidden')
  if (code === '429') throw new MonitorError('busy')
  if (code !== '200' || !body || body.data == null) throw new MonitorError('invalid')
  return { data: body.data as unknown, headers: response.headers }
}

function todayQuery(now: Date) {
  return '?' + new URLSearchParams({
    personal: 'true', startTime: new Date(midnight(+now)).toISOString(), endTime: now.toISOString()
  })
}

export const proxy: ProviderDefinition = {
  name: 'Codex Proxy RS',
  async login(address, username, prompt) {
    const root = normalizeRoot(address)
    const password = await prompt(root)
    if (!password) throw new MonitorError('cancelled')
    const { data, headers } = await request(root + '/api/admin/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password })
    })
    const cookie = headers.getSetCookie().map(h => h.split(';')[0].trim())
      .find(h => h.startsWith('cpr_admin_session='))
    const { expiresAt } = z.object({ expiresAt: iso }).parse(data)
    if (Date.parse(expiresAt) <= Date.now()) throw new MonitorError('expired')
    return JSON.stringify(sessionSchema.parse({ root, cookie, expiresAt }))
  },
  connect(session) {
    const { root, cookie, expiresAt } = sessionSchema.parse(JSON.parse(session))
    const checkSession = () => {
      if (Date.parse(expiresAt) <= Date.now()) throw new MonitorError('expired')
    }
    checkSession()
    const get = async <T>(metric: string, path: string, parse: (data: unknown) => T) => {
      const start = performance.now()
      let status = 'ok'
      try {
        checkSession()
        return parse((await request(normalizeRoot(root) + path, { headers: { cookie } })).data)
      } catch (error) {
        status = problemOf(error)
        throw error
      } finally {
        console.error('[usage-monitor]', metric, status, Math.round(performance.now() - start) + 'ms')
      }
    }
    return {
      getToday(now) {
        return get('summary', '/api/admin/usage/records/summary' + todayQuery(now), raw => mapUsage(raw, null))
      },
      getCacheRate(now) {
        return get('overview', '/api/admin/usage/insights/overview' + todayQuery(now), raw => {
          const rate = overview.parse(raw).cost.cachedTokenRate
          if (rate == null) throw new MonitorError('invalid')
          return rate
        })
      },
      getQuotas() { return get('groups', '/api/profile/groups', mapGroups) }
    }
  }
}
