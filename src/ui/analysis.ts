import { shanghaiDay, type Snapshot, type Detail, type DetailKind } from '../core'

type Value = number | null | undefined
const compact = new Intl.NumberFormat('en-US', { notation:'compact', maximumFractionDigits:2 })
const number = (v: Value) => v == null ? '--' : v.toLocaleString('en-US')
const percent = (v: Value) => v == null ? '--' : (v * 100).toFixed(2) + '%'
const latency = (v: Value) => v == null ? '--' : (Math.round(v/10)/100).toFixed(2) + ' 秒'
const clock = (ms: number) => new Date(ms + 28800000).toISOString().slice(11,16)

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const el = document.createElement(tag)
  el.className = className
  el.textContent = text
  return el
}
function rows(items: [string,string][]) {
  const list = element('div','rows')
  for (const [name, value] of items) {
    const row = element('div','',name)
    row.append(element('b','',value))
    list.append(row)
  }
  return list
}
function highlight(a: string, x: string, b: string, y: string, ratio: Value) {
  const head = element('div','highlight')
  for (const [name, value] of [[a,x],[b,y]]) {
    const item = element('span','',name)
    item.append(element('b','',value))
    head.append(item)
  }
  const split = element('div','split')
  const bar = element('div')
  bar.style.width = 100 * Math.max(0, Math.min(1, ratio ?? 0)) + '%'
  split.append(bar)
  return [head,split]
}

type Result = Detail & { at:number, accountId:string }
export function setupAnalysis(load: (kind:DetailKind) => Promise<unknown>) {
  const root = document.querySelector<HTMLDetailsElement>('#analysis')!
  const tabs = root.querySelectorAll<HTMLButtonElement>('.choices button')
  const body = root.querySelector<HTMLElement>('.insight')!
  const key = 'usage-monitor.analysis-open'
  try { root.open = localStorage.getItem(key) !== 'false' } catch { /* Storage may be unavailable. */ }
  let tab = 0, metric = 0, hidden = false
  let snapshot: Snapshot | undefined, owner = ''
  let details = new Map<DetailKind, Result | 'loading' | 'failed'>()
  const money = (v:Value, digits=2) => v == null ? '--' : hidden ? '$••.••' :
    '$' + v.toLocaleString('en-US',{ minimumFractionDigits:digits, maximumFractionDigits:digits })

  function fetchDetail(kind: DetailKind) {
    const cache = details
    if (cache.get(kind) === 'loading') return
    cache.set(kind,'loading')
    load(kind).then(value => {
      const result = value as Result | undefined
      if (!result?.at || result.accountId + shanghaiDay(result.at) !== owner || shanghaiDay(result.at) !== shanghaiDay(Date.now())) {
        throw Error('Invalid detail')
      }
      cache.set(kind,result)
    }).catch(() => cache.set(kind,'failed')).finally(() => {
      if (cache === details) render()
    })
  }
  function detail(kind:DetailKind, label:string, automatic=false) {
    if (automatic && !details.has(kind)) fetchDetail(kind)
    const result = details.get(kind)
    const header = element('div','controls')
    const button = element('button','load-detail',result === 'loading' ? '正在读取…' :
      result === 'failed' ? '读取失败，点击重试' : (result ? '刷新' : '查看') + label)
    button.type = 'button'
    button.disabled = result === 'loading'
    button.onclick = () => { fetchDetail(kind); render() }
    header.append(button)
    body.append(header)
    if (!result || typeof result === 'string') return
    header.append(element('span','spanInfo','截至 ' + clock(result.at)))
    return result
  }
  function trend(data:Snapshot) {
    const tools = element('div','controls')
    const buttons = element('div','segments')
    ;['Token','消费','请求','缓存率'].forEach((name,i) => {
      const button = element('button','',name)
      button.type = 'button'
      button.setAttribute('aria-pressed',String(i === metric))
      button.onclick = () => {
        metric = i
        render()
        body.querySelectorAll<HTMLButtonElement>('.segments button')[i].focus({preventScroll:true})
      }
      buttons.append(button)
    })
    tools.append(buttons)
    body.append(tools)
    const cost = new Map(data.usage.data?.points?.map(p => [p.bucket,p]))
    const counts = new Map(data.health?.data?.points?.map(p => [p.bucket,p.totalRequests]))
    const buckets = [...(metric === 2 ? counts.keys() : cost.keys())].sort()
    const first = buckets.findIndex(t => metric === 2 ? counts.get(t) : cost.get(t)?.totalTokens)
    const times = buckets.slice(Math.max(0, first - 2))
    const values = times.map(t => {
      const point = cost.get(t)
      if (metric === 2) return counts.get(t)
      if (!point) return null
      if (metric === 3) return point.inputTokens ? point.cachedTokens / point.inputTokens : null
      return metric === 0 ? point.totalTokens : point.estimatedCost
    })
    const interval = times.length > 1 ? Date.parse(times[1]) - Date.parse(times[0]) : 0
    if (interval > 0) tools.append(element('small','','每 ' + interval/60000 + ' 分钟统计一次'))
    if (hidden && metric === 1) body.append(element('p','','金额已隐藏'))
    else if (!values.some(v => v != null)) body.append(element('p','','暂无分时数据'))
    else {
      const peak = Math.max(...values.map(v => v ?? 0))
      const step = 10 ** Math.floor(Math.log10((peak || 3) / 3))
      const scale = metric === 3 ? 1 : Math.ceil((peak || 3) / (3 * step)) * 3 * step
      const fmt = (v:number) => metric === 3 ? percent(v) : metric === 1 ? money(v) : compact.format(v)
      const chart = element('div','chart')
      chart.tabIndex = 0
      chart.setAttribute('aria-label','分时用量，使用左右键切换时间')
      const divisions = metric === 3 ? 4 : 3
      for (let i=0; i<=divisions; i++) {
        const axis = element('div','axis')
        axis.style.top = i * 100 / divisions + '%'
        const value = scale * (divisions-i) / divisions
        axis.append(element('span','',metric === 3 ? Math.round(value*100)+'%' :
          (metric === 1 ? '$' : '') + compact.format(value)))
        chart.append(axis)
      }
      const plot = element('div','plot')
      for (const v of values) {
        const bar = element('i')
        bar.style.setProperty('--h',100*(v ?? 0)/scale+'%')
        plot.append(bar)
      }
      const tip = element('div','tip')
      tip.hidden = true
      tip.setAttribute('aria-live','polite')
      chart.append(plot,tip)
      const axis = element('div','xaxis')
      const ticks = Math.min(times.length,innerWidth < 500 ? 5 : 7)
      for (let i=0; i<ticks; i++) {
        const t = times[Math.round((times.length-1)*i/Math.max(1,ticks-1))]
        axis.append(element('span','',clock(Date.parse(t))))
      }
      let index = values.indexOf(peak)
      function select(i:number) {
        plot.children[index].classList.remove('sel')
        index = Math.min(times.length-1,Math.max(0,i))
        plot.children[index].classList.add('sel')
        const t = times[index], p = cost.get(t)
        const end = times[index+1] ? Date.parse(times[index+1]) : (metric === 2 ? data.health?.at : data.usage.at)
        tip.replaceChildren(element('b','',clock(Date.parse(t)) + (end ? ' – ' + clock(end) : '')))
        const sameTime = data.usage.at === data.health?.at
        const items: [string,string][] = []
        if (p && (metric !== 2 || sameTime)) items.push(['Token',number(p.totalTokens)],
          ['缓存率',percent(p.inputTokens ? p.cachedTokens/p.inputTokens : null)],['消费',money(p.estimatedCost,4)])
        if (metric === 2 || sameTime) items.push(['请求',number(counts.get(t))])
        for (const [label,value] of items) {
          const row = element('div','',label)
          row.append(element('b','',value))
          tip.append(row)
        }
        tip.hidden = false
        const x = chart.clientWidth * (index+.5)/times.length
        tip.style.left = Math.max(-32, x + tip.offsetWidth+10 > chart.clientWidth ? x-tip.offsetWidth-10 : x+10) + 'px'
      }
      chart.onpointerdown = chart.onpointermove = e => select(Math.floor((e.clientX-chart.getBoundingClientRect().left)/chart.clientWidth*times.length))
      const close = () => { tip.hidden=true; plot.children[index].classList.remove('sel') }
      chart.onpointerleave = chart.onblur = close
      chart.onkeydown = e => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); select(index+(e.key==='ArrowLeft'?-1:1)) }
        if (e.key === 'Escape') close()
      }
      body.append(chart,axis)
      const info = element('div','info')
      const at = metric === 2 ? data.health?.at : data.usage.at
      if (at && interval > 0 && 3600000 % interval === 0) {
        const end = Math.floor(at/interval)*interval
        const periods = Array.from({length:3600000/interval},(_,i)=>new Date(end-3600000+i*interval).toISOString())
        const points = periods.map(t=>cost.get(t))
        const total = metric === 2 ? periods.map(t=>counts.get(t)) :
          points.map(p=>metric === 1 ? p?.estimatedCost : metric === 3 ? p?.cachedTokens : p?.totalTokens)
        const inputs = points.reduce((s,p)=>s+(p?.inputTokens ?? 0),0)
        if (total.every(v=>v!=null) && (metric !== 3 || inputs)) {
          const group = element('span')
          group.append(element('small','',clock(end-3600000)+' – '+clock(end)),
            element('strong','',fmt(total.reduce<number>((s,v)=>s+(v ?? 0),0)/(metric===3 ? inputs : 1))))
          info.append(group)
        }
      }
      const best = element('span')
      best.append(element('small','',clock(Date.parse(times[index]))+' 峰值'),element('strong','',fmt(peak)))
      info.append(best)
      body.append(info)
    }
    const hour = detail('lastHour','最近 60 分钟')?.lastHour
    if (hour) body.append(rows([['总 Token',number(hour.totalTokens)],['请求',number(hour.requests)],['实际消费',money(hour.actualCost)]]))
  }
  function render() {
    body.replaceChildren()
    if (!snapshot || root.hidden || !root.open) return
    tabs.forEach((btn,i)=>btn.setAttribute('aria-pressed',String(i===tab)))
    const u = snapshot.usage.data, h = snapshot.health?.data
    const reading = tab === 3 || (tab === 0 && metric === 2) ? snapshot.health : snapshot.usage
    const at = reading?.at
    root.querySelector('#analysisTime')!.textContent = tab===4 ? '北京时间' :
      at ? (reading.error ? '旧数据 · ' : '北京时间 ') + '00:00 – ' + clock(at) : '暂无数据'
    if (tab === 0) trend(snapshot)
    if (tab === 1) {
      const rate = u?.inputTokens && u.cachedTokens != null ? u.cachedTokens/u.inputTokens : null
      body.append(...highlight('总 Token',(u?.approximateTokens?'≈':'')+number(u?.totalTokens),'输入缓存率',percent(rate),rate),
        rows([['输入',number(u?.inputTokens)],['输出',number(u?.outputTokens)],['缓存读取',number(u?.cachedTokens)],
          ['缓存写入',number(u?.cacheWriteTokens)],['未缓存输入',number(u?.inputTokens != null && u.cachedTokens != null ? u.inputTokens-u.cachedTokens : null)],
          ['请求缓存命中率',percent(u?.cacheHitRequestRate)]]),
        element('p','','缓存读取已包含在输入中，总量为输入与输出之和。'))
    }
    if (tab === 2) {
      const ratio = u?.noCacheCost && u.cacheSavings != null ? u.cacheSavings/u.noCacheCost : null
      body.append(...highlight('缓存节省',money(u?.cacheSavings),'节省比例',percent(ratio),ratio),
        rows([['无缓存费用',money(u?.noCacheCost)],['实际费用',money(u?.actualCost)],['标准费用',money(u?.standardCost)],
          ['服务层溢价',money(u?.tierPremium)],['每次请求',money(u?.costPerRequest,4)],['每次成功请求',money(u?.costPerSuccessfulRequest,4)]]),
        element('p','','费用覆盖率 '+percent(u?.coverageRate)+' · 币种 USD'))
    }
    if (tab === 3) {
      body.append(...highlight('成功率',percent(h?.successRate),'完成率',percent(h?.completionRate),h?.completionRate),
        rows([['全部请求',(h?.approximateRequests?'≈':'')+number(h?.totalRequests)],['成功',number(h?.successRequests)],
          ['取消',number(h?.cancelledRequests)],['未完成',number(h?.incompleteRequests)],['失败',number(h?.failedRequests)],['调用方错误',number(h?.callerErrorRequests)]]))
      const p = detail('performance','总耗时分布',true)?.performance
      if (p) body.append(rows([['P50',latency(p.latencyP50Ms)],['P95',latency(p.latencyP95Ms)],
        ['P99',latency(p.latencyP99Ms)],['延迟覆盖率',percent(p.latencyCoverage)]]))
    }
    if (tab === 4) {
      const items = detail('model','模型热点',true)?.items
      if (items?.length === 0) body.append(element('p','','暂无模型数据'))
      for (const item of items ?? []) {
        const group = element('div','hotspot')
        group.append(...highlight(item.name,percent(item.requestShare),item.costIncomplete?'部分费用':'费用',money(item.estimatedCost,4),item.requestShare),
          rows([['成功 / 全部',number(item.successCount)+' / '+number(item.requestCount)],['总 Token',number(item.totalTokens)],
            ['P95 总耗时',latency(item.latencyP95Ms)],['P95 首字',latency(item.firstTokenP95Ms)],
            ['错误 / 未完成',number(item.errorCount)+' / '+number(item.nonCompletionCount)],['重试',number(item.retryCount)]]))
        body.append(group)
      }
    }
  }
  tabs.forEach((button,i)=>button.onclick=()=>{tab=i;render()})
  root.ontoggle = () => {
    try { localStorage.setItem(key,String(root.open)) } catch { /* Session only. */ }
    render()
  }
  return {
    update(data?: Snapshot, accountId?: string, hide=false) {
      const next = accountId ? accountId+shanghaiDay(Date.now()) : ''
      if (owner !== next) {
        owner = next
        details = new Map()
        tab = metric = 0
      }
      snapshot = data
      hidden = hide
      root.hidden = data?.usage.data?.inputTokens == null && data?.health?.data?.successRequests == null
      render()
    }
  }
}
