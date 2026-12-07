// 从 radio-browser.info 拉公开电台目录。
//
//   node tools/fetch-radio-browser.mjs
//
// 一次性拉全库在这个网络环境里会被中间层重置（5000 行、5MB 就开始 RST）；
// 按名字翻到 US 的第 15 页时，深 offset 又要等几十秒。所以改成按国家取
// 「点播量最高的前几页」：build-data 的配额本来就按热度留台，前 3 页足够
// 覆盖单国上限；每个国家的结果马上落盘，被杀掉也能接着抓。
// 产物：
//   .tmp-research/radio/countries.json     各国台数（radio-browser 自己的统计）
//   .tmp-research/radio/by-country/XX.json 每国抓到的电台原始记录
//   .tmp-research/radio/stations-raw.json  合并去重后的全量
import fs from 'fs'
import path from 'path'

const OUT = '.tmp-research/radio'
const BY = path.join(OUT, 'by-country')
const PAGE = 1000
// 单国最多取前几页。US/CN 这类大国 3 页 = 3000 条，够 1900/1400 的配额挑
const PAGES = Number(process.env.FETCH_PAGES || 3)
const CONC = Number(process.env.FETCH_CONC || 5)
// 断点续抓默认跳过已有国家；每日同步用 FETCH_REFRESH=1 整轮重抓
const REFRESH = process.env.FETCH_REFRESH === '1'
// 两个镜像轮换；de1/de2 都会偶发 RST，靠重试熬过去
const MIRRORS = [
  'https://de2.api.radio-browser.info',
  'https://de1.api.radio-browser.info'
]
const UA = 'bs-radio/0.1 (personal globe project; node fetch)'

const sleep = ms => new Promise(r => setTimeout(r, ms))
let mirrorAt = 0

async function getJson(apiPath, tries = 5) {
  let last = ''
  for (let i = 0; i < tries; i++) {
    const base = MIRRORS[mirrorAt++ % MIRRORS.length]
    try {
      const res = await fetch(base + apiPath, {
        headers: { 'user-agent': UA, accept: 'application/json' },
        signal: AbortSignal.timeout(30000)
      })
      if (!res.ok) {
        last = `HTTP ${res.status}`
        await sleep(500 * (i + 1))
        continue
      }
      const text = await res.text()
      return JSON.parse(text)
    } catch (e) {
      last = e.name === 'TimeoutError' ? '超时' : String(e.cause?.code || e.message).slice(0, 60)
      await sleep(700 * (i + 1))
    }
  }
  throw new Error(last)
}

fs.mkdirSync(BY, { recursive: true })

const countries = await getJson('/json/countries')
fs.writeFileSync(path.join(OUT, 'countries.json'), JSON.stringify(countries))
const total = countries.reduce((a, c) => a + (c.stationcount || 0), 0)
console.log(`国家/地区 ${countries.length} 个，radio-browser 统计 ${total} 台`)

const picked = countries
  .filter(c => c.iso_3166_1 && c.stationcount > 0)
  .sort((a, b) => b.stationcount - a.stationcount)
let done = 0
const failed = []

async function fetchCountry(c) {
  const iso = c.iso_3166_1
  const file = path.join(BY, iso + '.json')
  if (!REFRESH && fs.existsSync(file)) {
    try {
      const old = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (Array.isArray(old)) {
        done++
        console.log(`跳过 ${iso}（已抓 ${old.length} 条）· ${done}/${picked.length}`)
        return
      }
    } catch { /* 文件坏了，重抓 */ }
  }
  const pages = Math.min(PAGES, Math.max(1, Math.ceil(c.stationcount / PAGE)))
  const rows = []
  try {
    for (let p = 0; p < pages; p++) {
      const page = await getJson(
        `/json/stations/bycountrycodeexact/${encodeURIComponent(iso)}` +
        `?limit=${PAGE}&offset=${p * PAGE}&order=clickcount&reverse=true&hidebroken=false`
      )
      if (!Array.isArray(page)) throw new Error('返回的不是数组')
      rows.push(...page)
      if (page.length < PAGE) break
    }
    // 按国家原子落盘：中途被杀，已经抓完的国家不会白抓
    const tmp = file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(rows))
    fs.renameSync(tmp, file)
  } catch (e) {
    failed.push(`${iso}: ${e.message}`)
    console.log(`失败 ${iso}：${e.message}`)
  }
  done++
  if (done % 10 === 0 || done === picked.length || failed.length) {
    console.log(`进度 ${done}/${picked.length} 国${failed.length ? ` · 失败 ${failed.length}` : ''}`)
  }
}

// 简单的滑动窗口并发：每国内部的翻页保持顺序，国家之间并行
let next = 0
await Promise.all(Array.from({ length: CONC }, async () => {
  while (next < picked.length) {
    const c = picked[next++]
    await fetchCountry(c)
  }
}))

// 合并：以磁盘上所有国家文件为准，同一个台可能在多个国家目录里出现
const all = []
const byUuid = new Set()
for (const f of fs.readdirSync(BY)) {
  if (!f.endsWith('.json')) continue
  try {
    const rows = JSON.parse(fs.readFileSync(path.join(BY, f), 'utf8'))
    if (!Array.isArray(rows)) continue
    for (const r of rows) {
      if (!r || !r.stationuuid || byUuid.has(r.stationuuid)) continue
      byUuid.add(r.stationuuid)
      all.push(r)
    }
  } catch { /* 坏文件跳过 */ }
}
fs.writeFileSync(path.join(OUT, 'stations-raw.json'), JSON.stringify(all))
const ok = all.filter(s => s.lastcheckok === 1).length
const geo = all.filter(s => Number.isFinite(s.geo_lat) && Number.isFinite(s.geo_long)).length
const hls = all.filter(s => s.hls).length
console.log(`\n抓到 ${all.length} 台（去重后）· 上次检测可用 ${ok} · 带坐标 ${geo} · HLS ${hls}`)
if (failed.length) console.log('失败国家（下次运行会重试）：', failed.join('；'))
console.log('→ .tmp-research/radio/stations-raw.json')
