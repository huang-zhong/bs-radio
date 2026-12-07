// 电台流实测探针：只信真正拉回来的字节，不信目录里的「上次可用」。
//
//   node tools/probe-streams.mjs [--all] [--new] [--primary] [--budget=秒] [--conc=20]
//
// 输入 public/data/stations.json（由 build-data 预打包）里的线路，
// 结果按 URL 写 .tmp-research/radio/quality.json：
//   live / ttfb / thr / rt / note / at / strikes / lastLive
// 12 小时内测过的线路默认跳过；--all 全量重测，--new 只测没测过的，
// --primary 只测每台第一条线路（首轮铺开用），--budget 给整轮设墙钟上限。
import fs from 'fs'
import path from 'path'
import { Readable } from 'stream'

const SRC = '.tmp-research/radio'
const QUALITY = path.join(SRC, 'quality.json')
const STATIONS = 'public/data/stations.json'

const args = process.argv.slice(2)
const flag = n => args.includes('--' + n)
const opt = (n, d) => {
  const a = args.find(x => x.startsWith('--' + n + '='))
  return a ? Number(a.slice(n.length + 3)) : d
}
const ALL = flag('all')
const ONLY_NEW = flag('new')
const PRIMARY = flag('primary')
const BUDGET = opt('budget', 0) // 秒
const CONC = opt('conc', Number(process.env.CONC || 20))
const FRESH_H = Number(process.env.FRESH_H || 12)
const TTFB_TIMEOUT = Number(process.env.TTFB_TIMEOUT || 10000)
const OVERALL_TIMEOUT = Number(process.env.OVERALL_TIMEOUT || 22000)
const READ_MS = Number(process.env.READ_MS || 2500)
const READ_MAX = 128 * 1024
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'

// 被掐断的 socket 常在 probe 返回之后才把拒绝抛出来；那是网络层的噪音，
// 记一行就行，不能让一条死链把整轮实测和缓存一起带走
process.on('unhandledRejection', e => {
  const msg = String(e?.cause?.code || e?.name || e?.message || e).slice(0, 80)
  console.error(`[probe] 忽略异步异常：${msg}`)
})

if (!fs.existsSync(STATIONS)) {
  console.error('public/data/stations.json 不存在：先执行 node tools/build-data.mjs')
  process.exit(1)
}
const stations = JSON.parse(fs.readFileSync(STATIONS, 'utf8'))
let quality = {}
try { quality = JSON.parse(fs.readFileSync(QUALITY, 'utf8')) } catch { /* 首轮还没有缓存 */ }

const now = Date.now()
const fresh = m => m && now - (m.at || 0) < FRESH_H * 3600e3

// 队列按「先铺开每台第一条线」排：流序号做第一维，台序做第二维。
// 没测过的永远排在复测前面，预算砍掉尾部时不会让新台永远轮不到
const queue = []
const seenUrl = new Set()
let freshCount = 0
for (let si = 0; si < 4; si++) {
  for (let i = 0; i < stations.length; i++) {
    const st = stations[i]
    const s = st.streams && st.streams[si]
    if (!s || !s.url || seenUrl.has(s.url)) continue
    seenUrl.add(s.url)
    if (PRIMARY && si > 0) continue
    const m = quality[s.url]
    if (ONLY_NEW && m) continue
    if (!ALL && fresh(m)) { freshCount++; continue }
    queue.push({
      url: s.url,
      bitrate: Number(s.bitrate) || 0,
      hls: !!s.hls || /\.m3u8(?:\?|$)/i.test(s.url),
      silent: !st.proven, // 没实测出可播线路的台，重测时安静按普通日志刷
      country: st.country
    })
  }
}
queue.sort((a, b) => (Number(!!quality[a.url]) - Number(!!quality[b.url])) || 0)

console.log(`队列 ${queue.length} 条线路（12h 内已测跳过 ${freshCount} 条，缓存共 ${Object.keys(quality).length} 条）· 并发 ${CONC}${BUDGET ? ` · 预算 ${BUDGET}s` : ''}`)

const sleep = ms => new Promise(r => setTimeout(r, ms))

// 同主机错峰：一个 Icecast 站同时被开二十条连接，源站会直接 RST 把活源判死。
// 按主机名分桶，桶内串行、桶间轮转
function spreadHosts(list) {
  const byHost = new Map()
  for (const x of list) {
    let h = ''
    try { h = new URL(x.url).hostname } catch { h = x.url }
    if (!byHost.has(h)) byHost.set(h, [])
    byHost.get(h).push(x)
  }
  const out = []
  let any = true
  while (any) {
    any = false
    for (const bucket of byHost.values()) {
      const x = bucket.shift()
      if (x) { out.push(x); any = true }
    }
  }
  return out
}

function classify(err) {
  const code = String(err?.cause?.code || err?.code || '')
  const msg = String(err?.cause?.message || err?.message || err || '')
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(code + msg)) return { note: '域名解析失败', transient: false }
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError') return { note: '连接超时', transient: true }
  if (/ECONNRESET|ECONNREFUSED|EPIPE|UND_ERR_SOCKET|other side closed/i.test(code + msg)) return { note: '连接被重置', transient: true }
  if (/CERT|SSL|TLS|UNABLE_TO_VERIFY/i.test(code + msg)) return { note: 'TLS 握手失败', transient: false }
  return { note: (code ? code + ' ' : '') + msg.slice(0, 60), transient: true }
}

// 读一小段就掐断：目的只是确认「有字节在流」，不是把直播灌进内存。
// thr 用实际读取窗口计，返回 { ttfb, thr }
async function readWindow(res, maxMs, maxBytes) {
  const reader = res.body.getReader()
  const t0 = Date.now()
  let ttfb = 0
  let bytes = 0
  const deadline = Date.now() + maxMs
  try {
    while (Date.now() < deadline) {
      const pending = reader.read()
      // 超时竞速后这条 read 仍可能因连接被掐而 reject；先挂个空 catch，
      // 否则 Node 会把它当成未处理拒绝，整轮实测连同缓存一起崩掉
      pending.catch(() => {})
      const { done, value } = await Promise.race([
        pending,
        sleep(Math.max(1, deadline - Date.now())).then(() => ({ done: true, value: null }))
      ])
      if (done) break
      if (!value || !value.length) continue
      if (!ttfb) ttfb = Date.now() - t0
      bytes += value.length
      if (bytes >= maxBytes) break
    }
  } catch (e) {
    if (!bytes) throw e
  } finally {
    // 只收 reader，不 abort 控制器：abort 会让别的待处理 socket 也一起炸
    try { reader.cancel() } catch { /* 已断开 */ }
  }
  const secs = Math.max(0.25, (Date.now() - t0) / 1000)
  return { ttfb, thr: Math.round(bytes / 1024 / secs) }
}

async function probeDirect(url) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), OVERALL_TIMEOUT)
  const t0 = Date.now()
  try {
    const ttfbTimer = setTimeout(() => ctrl.abort(), TTFB_TIMEOUT)
    const res = await fetch(url, {
      redirect: 'follow',
      headers: { 'user-agent': UA, accept: '*/*', 'icy-metadata': '0' },
      signal: ctrl.signal
    })
    clearTimeout(ttfbTimer)
    if (!res.ok) {
      const transient = res.status >= 500 || res.status === 429 || res.status === 408
      try { res.body?.cancel() } catch { /* ignore */ }
      return { live: false, ttfb: Date.now() - t0, thr: 0, note: `HTTP ${res.status}`, transient }
    }
    const type = String(res.headers.get('content-type') || '').toLowerCase()
    if (/text\/html|application\/json|text\/plain/i.test(type)) {
      try { res.body?.cancel() } catch { /* ignore */ }
      return { live: false, ttfb: Date.now() - t0, thr: 0, note: '源返回网页或文本', transient: false }
    }
    if (!res.body) return { live: false, ttfb: Date.now() - t0, thr: 0, note: '响应没有正文', transient: true }
    const { ttfb, thr } = await readWindow(res, READ_MS, READ_MAX)
    if (!thr) return { live: false, ttfb, thr: 0, note: '连上了但没有音频字节', transient: true }
    return { live: true, ttfb, thr, note: '' }
  } catch (e) {
    return { live: false, ttfb: Date.now() - t0, thr: 0, ...classify(e) }
  } finally {
    clearTimeout(timer)
    ctrl.abort()
  }
}

const isPlaylist = u => /\.m3u8?(?:\?|$)/i.test(u)

async function fetchText(url, ctrl, maxBytes = 512 * 1024) {
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'user-agent': UA, accept: '*/*' },
    signal: ctrl.signal
  })
  if (!res.ok) {
    const e = new Error(`HTTP ${res.status}`)
    e.httpStatus = res.status
    throw e
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > maxBytes) throw new Error('清单过大')
  return { text: buf.toString('utf8'), finalUrl: res.url || url }
}

async function probeHls(url) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), OVERALL_TIMEOUT)
  const t0 = Date.now()
  try {
    const { text, finalUrl } = await fetchText(url, ctrl)
    if (!/^\s*#EXTM3U/.test(text)) {
      return { live: false, ttfb: Date.now() - t0, thr: 0, note: '清单不是 m3u8', transient: false }
    }
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    let seg = ''
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]
      if (l.startsWith('#EXT-X-STREAM-INF')) {
        // master playlist：下一行才是子清单
        const nxt = lines.slice(i + 1).find(x => !x.startsWith('#'))
        if (nxt) { seg = nxt; break }
      }
    }
    if (!seg) {
      seg = lines.find(l => !l.startsWith('#')) || ''
    }
    if (!seg) {
      // 只有一行清单？可能是音频直链伪装，交给直连再试一次
      return await probeDirect(url)
    }
    const abs = new URL(seg, finalUrl).href
    if (isPlaylist(abs)) {
      // 多级清单：再抓一层，取第一条分片
      const sub = await fetchText(abs, ctrl)
      const first = sub.text.split(/\r?\n/).map(l => l.trim()).find(l => l && !l.startsWith('#'))
      if (!first) return { live: false, ttfb: Date.now() - t0, thr: 0, note: '清单没有分片', transient: false }
      seg = new URL(first, sub.finalUrl).href
    } else {
      seg = abs
    }
    const res = await fetch(seg, {
      redirect: 'follow',
      headers: { 'user-agent': UA, accept: '*/*' },
      signal: ctrl.signal
    })
    if (!res.ok) {
      return { live: false, ttfb: Date.now() - t0, thr: 0, note: `分片 HTTP ${res.status}`, transient: res.status >= 500 }
    }
    const type = String(res.headers.get('content-type') || '').toLowerCase()
    if (/text\/html/i.test(type)) {
      try { res.body?.cancel() } catch { /* ignore */ }
      return { live: false, ttfb: Date.now() - t0, thr: 0, note: '分片返回网页', transient: false }
    }
    if (!res.body) return { live: false, ttfb: Date.now() - t0, thr: 0, note: '分片没有正文', transient: true }
    const { ttfb, thr } = await readWindow(res, READ_MS, READ_MAX)
    if (!thr) return { live: false, ttfb, thr: 0, note: '分片没有数据', transient: true }
    return { live: true, ttfb, thr, note: '' }
  } catch (e) {
    const base = e.httpStatus
      ? { note: `清单 HTTP ${e.httpStatus}`, transient: e.httpStatus >= 500 }
      : classify(e)
    return { live: false, ttfb: Date.now() - t0, thr: 0, ...base }
  } finally {
    clearTimeout(timer)
    ctrl.abort()
  }
}

function save(m) {
  const prev = quality[m.url]
  const rec = {
    live: m.live,
    ttfb: m.ttfb,
    thr: m.thr,
    rt: m.live ? (m.bitrate ? m.thr * 8 >= m.bitrate : true) : false,
    note: m.note || '',
    at: Date.now()
  }
  if (!m.live) {
    // 第一次失败给一次缓冲：上次的活线结论挪进 lastLive，build 阶段 72 小时内仍按可播占位
    const ll = prev && (prev.live ? { at: prev.at, rt: prev.rt } : prev.lastLive)
    if (ll) rec.lastLive = ll
    rec.strikes = (prev && (prev.live ? 0 : prev.strikes || 0) || 0) + 1
  } else {
    rec.strikes = 0
  }
  quality[m.url] = rec
}

const started = Date.now()
let done = 0
let live = 0
let aborted = false
const outQueue = spreadHosts(queue)
const total = outQueue.length

async function worker() {
  while (!aborted) {
    if (BUDGET && (Date.now() - started) / 1000 > BUDGET) {
      aborted = true
      break
    }
    const item = outQueue.shift()
    if (!item) break
    let res
    try {
      res = item.hls ? await probeHls(item.url) : await probeDirect(item.url)
    } catch (e) {
      // 单条线路的意外异常不该掀翻整轮：记一笔继续下一条
      res = { live: false, ttfb: 0, thr: 0, ...classify(e) }
    }
    save({ ...item, ...res })
    done++
    if (res.live) live++
    if (done % 50 === 0 || done === total) {
      const rate = done / ((Date.now() - started) / 1000)
      const pct = total ? ((done / total) * 100).toFixed(0) : '0'
      console.log(`实测 ${done}/${total}（${pct}%）· 可播 ${live}（${total ? ((live / done) * 100).toFixed(0) : 0}%）· ${rate.toFixed(1)} 条/秒${res.live ? '' : ' · 最近：' + (res.note || '失败')}`)
    }
  }
}

try {
  await Promise.all(Array.from({ length: CONC }, worker))
} finally {
  // 中途被打断也要落盘：缓存是逐轮攒的，不能整轮白测
  const sorted = {}
  for (const k of Object.keys(quality).sort()) sorted[k] = quality[k]
  fs.writeFileSync(QUALITY, JSON.stringify(sorted))
  console.log(`\n本轮实测 ${done} 条，可播 ${live} 条${aborted ? '（预算到，提前收工）' : ''}；缓存 ${Object.keys(quality).length} 条 → ${QUALITY}`)
}
