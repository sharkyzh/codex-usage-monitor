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
const costEnvelope = z.object({ cost: z.unknown() })
const iso = z.iso.datetime({ offset: true })
const ratio = amount.pipe(z.number().max(1))
const bucket = iso.transform(value => new Date(value).toISOString())
const costCard = z.object({
  totalTokens: count, inputTokens: count, outputTokens: count, cachedTokens: count, cacheWriteTokens: count.optional(),
  estimatedCost: amount.nullish(), standardCost: amount.nullish(), noCacheCost: amount.nullish(),
  cacheSavings: amount.nullish(), tierPremium: amount.nullish(), tokensPerRequest: amount.nullish(),
  costPerRequest: amount.nullish(), costPerSuccessfulRequest: amount.nullish(), cacheHitRequestRate: ratio.nullish(),
  costs: z.array(z.object({ currency: z.string(), estimatedAmount: amount.nullish() })).optional(),
  coverage: z.object({ known: count, unknown: count, partial: count }).optional()
})
const costPoints = z.array(z.object({
  bucket, totalTokens: count, inputTokens: count, cachedTokens: count, estimatedCost: amount.nullish().transform(v => v ?? null)
}))
const healthCard = z.object({ health: z.object({
  totalRequests: count, successRequests: count, failedRequests: count, cancelledRequests: count,
  incompleteRequests: count, callerErrorRequests: count, successRate: ratio.nullish(), completionRate: ratio.nullish()
}) })
const healthPoints = z.object({ health: z.object({ points: z.array(z.object({ bucket, totalRequests: count })) }) })
const nullableAmount = amount.nullish().transform(v => v ?? null)
const performanceCard = z.object({ performance: z.object({
  latencyP50Ms: nullableAmount, latencyP95Ms: nullableAmount, latencyP99Ms: nullableAmount,
  latencyCoverage: ratio.nullish().transform(v => v ?? null)
}) })
const diagnostics = z.object({
  dimension: z.string(),
  items: z.array(z.object({
    name: z.string().trim().min(1).max(256), requestCount: count, successCount: count, requestShare: ratio,
    estimatedCost: nullableAmount, costIncomplete: z.boolean(), totalTokens: count, latencyP95Ms: nullableAmount,
    firstTokenP95Ms: nullableAmount, errorCount: count, nonCompletionCount: count, retryCount: count
  }))
})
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
    approximateTokens: !logicalRequests && abbreviated(raw, 'totalTokens'),
    approximateRequests: !logicalRequests && abbreviated(raw, 'totalRequests'),
    cacheRate: overview.safeParse(extra).data?.cost.cachedTokenRate ?? null
  }
}

function abbreviated(raw: unknown, key: string) {
  return /[kmb]\s*$/i.test(String((raw as Record<string, unknown>)[key]))
}

function mapCost(raw: unknown): Usage | undefined {
  const parsed = costCard.safeParse(raw)
  if (!parsed.success) return
  const { costs, coverage, estimatedCost, ...values } = parsed.data
  const billable = coverage ? coverage.known + coverage.unknown + coverage.partial : 0
  const coverageRate = coverage && billable ? coverage.known / billable : null
  const usd = !costs?.length || (costs.length === 1 && costs[0].currency === 'USD')
  const points = costPoints.safeParse((raw as { points?: unknown }).points).data
  if (values.cachedTokens > values.inputTokens) return
  if (!usd) {
    values.standardCost = values.noCacheCost = values.cacheSavings = values.tierPremium = null
    values.costPerRequest = values.costPerSuccessfulRequest = null
    for (const point of points ?? []) point.estimatedCost = null
  }
  return {
    ...values, coverageRate, points, currency:'USD', requests:null, cacheRate:null,
    actualCost: usd && (coverageRate == null || coverageRate === 1)
      ? estimatedCost ?? costs?.[0]?.estimatedAmount ?? null : null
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

function todayQuery(now: Date, start = midnight(+now)) {
  return '?' + new URLSearchParams({
    personal: 'true', startTime: new Date(start).toISOString(), endTime: now.toISOString()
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
    const insight = '/api/admin/usage/insights/'
    const card = (now: Date, name: string) => insight + 'overview' + todayQuery(now) + '&card=' + name
    // The monitor passes one Date object to every metric in a refresh.
    const summaries = new WeakMap<Date, Promise<Usage>>()
    const costs = new WeakMap<Date, Promise<unknown>>()
    function fallback(now: Date) {
      if (!summaries.has(now)) summaries.set(now, get('summary', '/api/admin/usage/records/summary' + todayQuery(now), raw => mapUsage(raw, null)))
      return summaries.get(now)!
    }
    function readCost(now: Date) {
      if (!costs.has(now)) costs.set(now, get('cost', card(now, 'cost'), raw => costEnvelope.parse(raw).cost))
      return costs.get(now)!
    }
    return {
      async getToday(now) {
        let usage
        try { usage = mapCost(await readCost(now)) }
        catch (e) { if (problemOf(e) !== 'invalid') throw e }
        if (!usage) return fallback(now)
        if (usage.actualCost == null) {
          try { usage.actualCost = (await fallback(now)).actualCost }
          catch (e) {
            if (problemOf(e) === 'expired') throw e
            usage.costError = problemOf(e)
          }
        }
        return usage
      },
      async getCacheRate(now) {
        let cost
        try { cost = await readCost(now) }
        catch (e) {
          if (problemOf(e) !== 'invalid') throw e
          cost = await get('overview', insight + 'overview' + todayQuery(now), raw => overview.parse(raw).cost)
        }
        const inputs = z.object({ inputTokens:count, cachedTokens:count }).safeParse(cost).data
        if (inputs?.inputTokens === 0) return null
        const rate = overview.parse({ cost }).cost.cachedTokenRate
        if (rate != null) return rate
        if (inputs && inputs.cachedTokens <= inputs.inputTokens) return inputs.cachedTokens / inputs.inputTokens
        throw new MonitorError('invalid')
      },
      async getHealth(now) {
        try {
          return await get('health', card(now, 'health'), raw => ({
            ...healthCard.parse(raw).health, points:healthPoints.safeParse(raw).data?.health.points
          }))
        } catch (e) {
          if (problemOf(e) !== 'invalid') throw e
          const usage = await fallback(now)
          return { totalRequests:usage.requests!, approximateRequests:usage.approximateRequests }
        }
      },
      async getDetail(now, kind) {
        if (kind === 'performance') return get(kind, card(now, 'performance') + '&metric=total', raw => performanceCard.parse(raw))
        if (kind === 'lastHour') {
          const start = +now - 3600000
          const path = insight + 'overview' + todayQuery(now, start) + '&card='
          const [cost, requests] = await Promise.all([
            get(kind, path + 'cost', raw => mapCost(costEnvelope.parse(raw).cost)),
            get(kind, path + 'health', raw => healthCard.parse(raw).health.totalRequests)
          ])
          if (cost?.totalTokens == null) throw new MonitorError('invalid')
          return { lastHour: { startTime:new Date(start).toISOString(), endTime:now.toISOString(),
            totalTokens:cost.totalTokens, actualCost:cost.actualCost, requests } }
        }
        return get(kind, insight + 'diagnostics' + todayQuery(now) + '&dimension=' + kind, raw => {
          const { dimension, items } = diagnostics.parse(raw)
          if (dimension !== kind) throw new MonitorError('invalid')
          return { items }
        })
      },
      getQuotas() { return get('groups', '/api/profile/groups', mapGroups) }
    }
  }
}
