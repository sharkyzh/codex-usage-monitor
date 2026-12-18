export interface Usage {
  totalTokens: number | null
  requests: number | null
  cacheRate: number | null
  actualCost: number | null
  costError?: Problem
  currency: string
  approximateTokens?: boolean
  approximateRequests?: boolean
  inputTokens?: number
  outputTokens?: number
  cachedTokens?: number
  cacheWriteTokens?: number
  cacheHitRequestRate?: number | null
  standardCost?: number | null
  noCacheCost?: number | null
  cacheSavings?: number | null
  tierPremium?: number | null
  costPerRequest?: number | null
  costPerSuccessfulRequest?: number | null
  tokensPerRequest?: number | null
  coverageRate?: number | null
  points?: CostPoint[]
}
export interface CostPoint {
  bucket: string
  totalTokens: number
  inputTokens: number
  cachedTokens: number
  estimatedCost: number | null
}
export interface Health {
  totalRequests: number
  approximateRequests?: boolean
  successRequests?: number
  failedRequests?: number
  cancelledRequests?: number
  incompleteRequests?: number
  callerErrorRequests?: number
  successRate?: number | null
  completionRate?: number | null
  points?: { bucket: string, totalRequests: number }[]
}
export interface Diagnostic {
  name: string
  requestCount: number
  successCount: number
  requestShare: number
  estimatedCost: number | null
  costIncomplete: boolean
  totalTokens: number
  latencyP95Ms: number | null
  firstTokenP95Ms: number | null
  errorCount: number
  nonCompletionCount: number
  retryCount: number
}
export type DetailKind = 'performance' | 'model' | 'lastHour'
export interface Detail {
  performance?: { latencyP50Ms: number | null, latencyP95Ms: number | null, latencyP99Ms: number | null, latencyCoverage: number | null }
  items?: Diagnostic[]
  lastHour?: { startTime: string, endTime: string, totalTokens: number, actualCost: number | null, requests: number }
}
export interface QuotaWindow {
  period: 'daily' | 'weekly' | 'monthly' | 'total'
  used: number
  limit: number
  resetsAt: string | null
}
export interface Quota {
  id: string
  name: string
  windows: QuotaWindow[]
}

export interface IUsageProvider {
  getToday(now: Date): Promise<Usage>
  getCacheRate?(now: Date): Promise<number | null>
  getHealth?(now: Date): Promise<Health>
  getDetail?(now: Date, kind: DetailKind): Promise<Detail>
  getQuotas(): Promise<Quota[]>
}

// Each adapter owns the format of its opaque session and authenticates locally.
export interface ProviderDefinition {
  name: string
  login(root: string, username: string, password: (verifiedRoot: string) => Promise<string>): Promise<string>
  connect(session: string): IUsageProvider
}
export type Problem = 'expired' | 'forbidden' | 'offline' | 'invalid' | 'busy' | 'address' | 'cancelled' | 'storage'
export class MonitorError extends Error {
  constructor(readonly problem: Problem) { super(problem) }
}
export const problemOf = (error: unknown): Problem =>
  error instanceof MonitorError ? error.problem : 'invalid'

export interface Reading<T> {
  data: T | null
  at: number | null
  error: Problem | null
}
export interface Snapshot {
  usage: Reading<Usage>
  quotas: Reading<Quota[]>
  rate?: Reading<number>
  health?: Reading<Health>
  pending?: Metric[]
}
type Metric = 'usage' | 'rate' | 'health' | 'quotas'
export function limiting(group?: Quota) {
  const remaining = (w: QuotaWindow) => Math.max(0, w.limit - w.used)
  return group?.windows.reduce<QuotaWindow | undefined>((best, w) =>
    !best || remaining(w) < remaining(best) ? w : best, undefined)
}
const SHANGHAI_OFFSET = 28800000
const DAY_MS = 86400000
const MIN_FORECAST_ELAPSED: Partial<Record<QuotaWindow['period'], number>> = {
  daily: 3600000,
  weekly: 6 * 3600000,
  monthly: DAY_MS
}

export type PaceMode = 'realtime' | 'day'

export type QuotaForecast =
  | { kind: 'sufficient' }
  | { kind: 'exhaust', at: number }

export interface QuotaPace {
  mode: PaceMode
  startsAt: number
  resetsAt: number
  elapsedRatio: number
  elapsedDays?: number
  totalDays?: number
  forecast: QuotaForecast | null
}

function previousShanghaiMonth(ms: number) {
  const d = new Date(ms + SHANGHAI_OFFSET)
  const year = d.getUTCFullYear()
  const month = d.getUTCMonth()
  const day = d.getUTCDate()
  const targetYear = month === 0 ? year - 1 : year
  const targetMonth = month === 0 ? 11 : month - 1
  const maxDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()
  return Date.UTC(
    targetYear, targetMonth, Math.min(day, maxDay),
    d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()
  ) - SHANGHAI_OFFSET
}

export function quotaPace(window: QuotaWindow, refTime: number, now = refTime, mode: PaceMode = 'realtime'): QuotaPace | null {
  if (!window.resetsAt || window.period === 'total' || window.limit <= 0) return null
  const resetsAt = Date.parse(window.resetsAt)
  if (!Number.isFinite(resetsAt) || now >= resetsAt) return null
  const startsAt = window.period === 'daily' ? resetsAt - DAY_MS
    : window.period === 'weekly' ? resetsAt - 7 * DAY_MS
    : previousShanghaiMonth(resetsAt)
  const duration = resetsAt - startsAt
  const sampleAt = Math.min(refTime, now)
  const elapsedMs = sampleAt - startsAt
  if (duration <= 0 || elapsedMs < 0 || elapsedMs >= duration) return null
  const effectiveMode: PaceMode = mode === 'day' && window.period !== 'daily' ? 'day' : 'realtime'
  if (effectiveMode === 'day') {
    const totalDays = Math.max(1, Math.round(duration / DAY_MS))
    const elapsedDays = Math.min(totalDays, Math.floor(elapsedMs / DAY_MS) + 1)
    const elapsedRatio = elapsedDays / totalDays
    let forecast: QuotaForecast | null = null
    if (window.used < window.limit) {
      const usedRatio = window.used / window.limit
      if (usedRatio <= elapsedRatio) {
        forecast = { kind: 'sufficient' }
      } else {
        const exhaustDay = Math.min(totalDays, Math.ceil(elapsedDays / usedRatio - 1e-9))
        forecast = { kind: 'exhaust', at: startsAt + (exhaustDay - 1) * DAY_MS }
      }
    }
    return { mode: 'day', startsAt, resetsAt, elapsedRatio, elapsedDays, totalDays, forecast }
  }
  const elapsedRatio = elapsedMs / duration
  const minElapsed = MIN_FORECAST_ELAPSED[window.period] ?? 0
  let forecast: QuotaForecast | null = null
  if (window.used < window.limit && elapsedMs >= minElapsed) {
    const usedRatio = window.used / window.limit
    if (usedRatio <= elapsedRatio) {
      forecast = { kind: 'sufficient' }
    } else {
      const exhaustAt = startsAt + elapsedMs / usedRatio
      forecast = exhaustAt >= resetsAt - 60000 ? { kind: 'sufficient' }
        : exhaustAt > now ? { kind: 'exhaust', at: exhaustAt }
        : null
    }
  }
  return { mode: 'realtime', startsAt, resetsAt, elapsedRatio, forecast }
}

export const shanghaiDay = (ms: number) => new Date(ms + SHANGHAI_OFFSET).toISOString().slice(0, 10)
export const midnight = (ms: number) => Date.parse(shanghaiDay(ms) + 'T00:00:00+08:00')

function empty<T>(): Reading<T> { return { data: null, at: null, error: null } }

class Cache<T> {
  value = empty<T>()
  next = 0

  async read(now: number, interval: number, get: () => Promise<T | null>) {
    try {
      this.value = { data: await get(), at: now, error: null }
      this.next = now + interval
    } catch (e) {
      const error = problemOf(e)
      this.value = { ...this.value, error }
      this.next = now + 60000
    }
  }
}

export class Monitor {
  private usage = new Cache<Usage>()
  private quotas = new Cache<Quota[]>()
  private rate = new Cache<number>()
  private health = new Cache<Health>()
  private pending = new Map<Metric, Promise<void>>()
  private day?: string

  constructor(private readonly provider: IUsageProvider, cached?: Snapshot) {
    if (cached) {
      const at = cached.usage.at ?? cached.rate?.at ?? cached.quotas.at ?? cached.health?.at
      if (at != null) this.day = shanghaiDay(at)
      // Snapshots written before precision flags cannot distinguish rounded totals.
      if (!provider.getHealth || cached.health) this.usage.value = cached.usage
      this.quotas.value = cached.quotas
      if (cached.rate) this.rate.value = cached.rate
      if (cached.health) this.health.value = cached.health
    }
  }

  // Without a cursor callers receive the complete result. A panel passes the
  // previous pending count so completions between tool calls are never missed.
  async read(force = false, now = Date.now(), remaining?: number, scope: 'all' | 'usage' | 'quotas' = 'all'): Promise<Snapshot> {
    if (this.day !== shanghaiDay(now)) {
      this.day = shanghaiDay(now)
      this.usage = new Cache()
      this.quotas = new Cache()
      this.rate = new Cache()
      this.health = new Cache()
      this.pending = new Map()
    }
    const pending = this.pending
    const start = <T>(key: Metric, cache: Cache<T>, interval: number, get: () => Promise<T | null>) => {
      if (!pending.has(key) && (force || now >= cache.next)) {
        pending.set(key, cache.read(now, interval, get).finally(() => { pending.delete(key) }))
      }
    }
    const date = new Date(now)
    if (scope !== 'quotas') start('usage', this.usage, 60000, () => this.provider.getToday(date))
    if (scope !== 'usage') start('quotas', this.quotas, 300000, () => this.provider.getQuotas())
    if (scope !== 'quotas' && this.provider.getCacheRate) {
      start('rate', this.rate, 60000, () => this.provider.getCacheRate!(date))
    }
    if (scope !== 'quotas' && this.provider.getHealth) {
      start('health', this.health, 60000, () => this.provider.getHealth!(date))
    }
    if (remaining === undefined) await Promise.all(pending.values())
    else if (pending.size && (remaining === pending.size ||
      (!remaining && !this.usage.value.at && !this.quotas.value.at && !this.rate.value.at && !this.health.value.at))) {
      await Promise.race(pending.values())
    }
    if ([this.usage.value.error, this.quotas.value.error, this.rate.value.error, this.health.value.error].includes('expired')) {
      throw new MonitorError('expired')
    }
    const snapshot: Snapshot = { usage: this.usage.value, quotas: this.quotas.value }
    if (this.provider.getHealth) {
      snapshot.health = this.health.value
      const health = snapshot.health.data
      if (health && snapshot.usage.data) snapshot.usage = { ...snapshot.usage, data: {
        ...snapshot.usage.data, requests: health.totalRequests, approximateRequests: health.approximateRequests
      } }
    }
    if (this.provider.getCacheRate) {
      snapshot.rate = this.rate.value
      const data = snapshot.usage.data
      if (data) snapshot.usage = { ...snapshot.usage, data: { ...data, cacheRate: this.rate.value.data } }
    }
    if (this.pending.size) snapshot.pending = [...this.pending.keys()]
    return snapshot
  }
}
