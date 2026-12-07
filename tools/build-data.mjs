// 把 radio-browser 的原始目录 + 本机探针结果打包成前端直接可用的静态资源。
//
//   node tools/build-data.mjs
//
// 输入：
//   .tmp-research/radio/stations-raw.json   tools/fetch-radio-browser.mjs 的产物
//   .tmp-research/radio/quality.json        tools/probe-streams.mjs 的产物（可缺省）
//   tools/geo/world.json                    Natural Earth 1:110m 国界轮廓（仓库内自带）
//   tools/geo/cities-top.json               GeoNames 各国人口大城（仓库内自带）
//   tools/geo/cn-cities.json                GeoNames 中文城市词典（tools/gen-zh-cities.mjs 生成）
// 输出：
//   public/data/world.json / public/data/stations.json
import fs from 'fs'
import path from 'path'

const SRC = '.tmp-research/radio'
const OUT = 'public/data'
const read = f => fs.readFileSync(f, 'utf8')
const geoWorld = JSON.parse(read('tools/geo/world.json'))
const citiesTop = JSON.parse(read('tools/geo/cities-top.json')).top
const zhGeo = fs.existsSync('tools/geo/cn-cities.json')
  ? JSON.parse(read('tools/geo/cn-cities.json'))
  : null
const raw = JSON.parse(read(path.join(SRC, 'stations-raw.json')))
// 本地种子源：radio-browser 目录缺收的官方线路（央广、CRI 等）。
// 字段沿用 radio-browser 原始格式，走同一条筛选/实测流水线
const SEED_FILE = 'tools/seed/zh-stations.json'
const seeds = fs.existsSync(SEED_FILE)
  ? JSON.parse(read(SEED_FILE)).map(s => ({
      clickcount: 20000,
      lastcheckok: 1,
      ...s,
      stationuuid: s.stationuuid || 'seed-' + s.name
    }))
  : []
if (seeds.length) console.log('种子源', seeds.length, '个电台')
const measured = fs.existsSync(path.join(SRC, 'quality.json'))
  ? JSON.parse(read(path.join(SRC, 'quality.json')))
  : null
if (measured) console.log('实测缓存', Object.keys(measured).length, '条线路')

// 单国上限。小国也留足空间，真正删台的是「没有可用地址」而不是名额。
// CAP_TOTAL 兜住总量：按分数从高到低留，但每国至少留 1 台。
const CAP = Number(process.env.CAP || 260)
const CAP_TOTAL = Number(process.env.CAP_TOTAL || 15000)
const CAP_BY = {
  CN: 1400, TW: 300, HK: 120, MO: 40,
  US: 1900, BR: 1400, DE: 1000, RU: 900, FR: 800, GB: 800, MX: 800, AR: 700,
  CA: 700, AU: 700, IN: 700, IT: 650, ES: 650, NL: 500, PL: 500, SE: 450,
  CH: 450, AT: 450, BE: 400, PT: 400, GR: 350, TR: 400, ID: 500, JP: 450,
  KR: 300, PH: 300, TH: 260, VN: 260, MY: 240, SG: 80, NZ: 240, ZA: 260,
  EG: 220, SA: 220, AE: 180, IL: 180, IR: 200, PK: 200, BD: 120, NG: 220,
  CO: 400, CL: 400, PE: 350, VE: 250, EC: 250, UY: 150, PY: 150, BO: 180,
  DO: 200, GT: 150, CR: 120, PA: 100, CU: 80, PR: 80, JM: 50, TT: 40,
  UA: 300, RO: 260, CZ: 260, HU: 200, BG: 200, HR: 160, RS: 160, SK: 140,
  SI: 120, LT: 120, LV: 110, EE: 100, FI: 300, NO: 260, DK: 240, IE: 220,
  IS: 60, LU: 40, MT: 30, CY: 40
}

// ---------- 地理工具 ----------
const pointInRing = (ring, lon, lat) => {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}
const inLand = (rings, lon, lat) => {
  if (!rings || !rings.length) return true
  for (const rg of rings) if (pointInRing(rg, lon, lat)) return true
  return false
}
const byIso = Object.fromEntries(geoWorld.countries.map(c => [c.iso, c]))
const geoIso = new Set(Object.keys(byIso))
// Natural Earth 1:110m 不单列港澳；两地电台就贴在珠江口岸边，借大陆多边形落点
for (const [cc, name] of [['HK', '中国香港'], ['MO', '中国澳门']]) {
  if (geoIso.has(cc)) continue
  byIso[cc] = { ...byIso.CN, iso: cc, name }
  geoIso.add(cc)
}

// 同点名多台散开时用：黄金角螺旋，每步都验证还在陆地内
const placeCount = {}
const anchorFix = new Map()
function landAnchor(base, rings, key) {
  if (inLand(rings, base[1], base[0])) return base
  const cached = anchorFix.get(key)
  if (cached) return cached
  for (const rr of [0.02, 0.05, 0.12, 0.3, 0.7]) {
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2
      const la = base[0] + rr * Math.sin(a)
      const lo = base[1] + rr * Math.cos(a)
      if (inLand(rings, lo, la)) {
        const fix = [la, lo]
        anchorFix.set(key, fix)
        return fix
      }
    }
  }
  anchorFix.set(key, base)
  return base
}
function landScatter(base, rings, key, step, cap) {
  const n = (placeCount[key] = (placeCount[key] || 0) + 1)
  const a0 = landAnchor(base, rings, key)
  const ang = n * 2.399963
  const rad = Math.min(cap, step * Math.sqrt(n))
  for (let k = 0; k < 5; k++) {
    const rr = rad / (1 << k)
    if (rr < 0.004) break
    const la = a0[0] + rr * Math.sin(ang)
    const lo = a0[1] + rr * Math.cos(ang)
    if (inLand(rings, lo, la)) return [Math.round(la * 1000) / 1000, Math.round(lo * 1000) / 1000]
  }
  for (const rr of [0.02, 0.05, 0.12, 0.3]) {
    for (let i = 0; i < 24; i++) {
      const a = (((i + n * 5) % 24) / 24) * Math.PI * 2
      const la = a0[0] + rr * Math.sin(a)
      const lo = a0[1] + rr * Math.cos(a)
      if (inLand(rings, lo, la)) return [Math.round(la * 1000) / 1000, Math.round(lo * 1000) / 1000]
    }
  }
  return [Math.round(a0[0] * 1000) / 1000, Math.round(a0[1] * 1000) / 1000]
}
// 港澳这类城市州：1:110m 海岸线太粗，inLand 会把澳门判成海再锚去珠海；
// 直接以城市坐标做微距散布，不过国界多边形
function tinyScatter(base, key, step, cap) {
  const n = (placeCount[key] = (placeCount[key] || 0) + 1)
  const ang = n * 2.399963
  const rad = Math.min(cap, step * Math.sqrt(n))
  return [
    Math.round((base[0] + rad * Math.sin(ang)) * 1000) / 1000,
    Math.round((base[1] + rad * Math.cos(ang)) * 1000) / 1000
  ]
}

const foldName = s => String(s || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()

// 国家城市表：fold(城名) → [lat, lng, name, pop]，同国同名取人口最大的
const cityIndex = {}
for (const [cc, list] of Object.entries(citiesTop)) {
  const m = new Map()
  for (const c of list) {
    const k = foldName(c[2])
    if (!k) continue
    const cur = m.get(k)
    if (!cur || c[3] > cur[3]) m.set(k, c)
  }
  cityIndex[cc] = m
}

// ---------- 频道名清洗与分类 ----------
const trimName = s => String(s || '')
  .replace(/[\u0000-\u001f]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()

// 「Radio X (128kbps)」「X FM [MP3]」「X - HD」这类尾巴不算台名
const cleanName = s => trimName(s)
  .replace(/\s*[(（[][^)）\]]{0,18}[)）\]]/g, m => /(?:kbps|kbit|\d{2,4}\s*k\b|mp3|aac|ogg|opus|flac|hls|hd|sd|live|online|web)/i.test(m) ? '' : m)
  .replace(/\b\d{2,4}\s*kbps\b/gi, '')
  .replace(/\b(uhd|fhd|hd|sd|4k|8k)\b$/i, '')
  .replace(/\s{2,}/g, ' ')
  .trim()

const normName = s => cleanName(s)
  .replace(/[\s\u3000·・\-_—~～|｜+＋]+/g, '')
  .replace(/(\d{2,4})kbps|mp3|aac|ogg|opus|flac|hls/gi, '')
  .toLowerCase()

const NEWS_RE = /news|新闻|新聞|资讯|資訊|information|actualit|noticias|nachrichten|jornal|journal|depeche|aktuell/i
const SPORT_RE = /sport|体育|體育|deportes|esporte|football|soccer|basket|baseball|hockey|tennis|nfl|nba|cricket/i
const TALK_RE = /talk|speech|谈话|脫口|脱口|interview|debate|comedy|podcast|storytelling|radioplay|hörspiel|culture|kultur/i
const MUSIC_RE = /music|音乐|音樂|musik|música|musica|pop\b|rock|jazz|classical|dance|electro|house|techno|trance|rave|hip.?hop|rap\b|hits?\b|oldies|folk|country|metal|punk|reggae|blues|soul|funk|latin|salsa|reggaeton|k.?pop|j.?pop|anime|soundtrack|chill|lounge|ambient|easy listening|schlager|volksmusik|opera|choir|gospel|samba|bossa|sertanejo|forro|pagode|axé|fado|flamenco|bolero|cumbia|banda|norteño|mariachi|rancher|couple|zydeco|bluegrass|ska|dubstep|drum|bass|edm|dj\b/i
// 广播剧/清谈类也算 talk，但名字里写「音乐台」的以音乐为准
const pickGroup = (tags, name) => {
  const hay = name + ' ' + tags.join(' ')
  if (tags.some(t => /^(news|information|actualit|noticias|nachrichten|journal)$/i.test(t)) || NEWS_RE.test(name)) return 'news'
  if (tags.some(t => /^(sport|sports|deportes|esportes)$/i.test(t)) || SPORT_RE.test(name)) return 'sports'
  if (tags.some(t => /^(talk|speech|comedy|culture|podcast)$/i.test(t)) || TALK_RE.test(name)) return 'talk'
  if (tags.some(t => MUSIC_RE.test(t)) || MUSIC_RE.test(hay)) return 'music'
  return 'other'
}
const ZH_LANG_RE = /chinese|mandarin|cantonese|hokkien|taiwanese|wuu|min nan|客语|客家|^zh$/i
const isZh = (s, cc) => ['CN', 'TW', 'HK', 'MO'].includes(cc) || ZH_LANG_RE.test(s.language || '') || ZH_LANG_RE.test(s.languagecodes || '')

const flagOf = cc => cc && cc.length === 2
  ? String.fromCodePoint(...[...cc.toUpperCase()].map(c => 0x1f1e6 + c.charCodeAt(0) - 65))
  : ''

const PLAYABLE = /mp3|aac|ogg|opus|flac|mpegurl|hls|vorbis|aac\+/i
const BAD_URL = /\.(?:pls|m3u|asx|ram|wax|wvx)(?:\?|$)/i

function streamUrl(s) {
  const u = trimName(s.url_resolved || s.url || '')
  if (!/^https?:\/\//i.test(u)) return ''
  if (BAD_URL.test(u)) return ''
  if (/\[[0-9a-f:.]+\]/i.test(u)) return '' // IPv6 字面量，本机没有 v6 出口
  return u
}

// ---------- 候选筛选 + 同名合并 ----------
let dropped = { name: 0, codec: 0, url: 0, country: 0, dupUrl: 0 }
const candidates = []
const seenUrl = new Set()
// radio-browser 里有的站把码率写成 bps（320000），有的写 kbps（320）；
// 统一归到 kbps，否则 rt 判定和排序都会差三个数量级
const kbps = v => {
  const n = Number(v) || 0
  return n > 1000 ? Math.round(n / 1000) : n
}
const sortedRaw = [...seeds, ...raw].sort((a, b) => scoreOf(b) - scoreOf(a))
function scoreOf(s) {
  return (Number(s.clickcount) || 0) * 2 +
    (Number(s.votes) || 0) * 0.08 +
    (s.lastcheckok === 1 ? 800 : 0) +
    kbps(s.bitrate) * 2
}

for (const s of sortedRaw) {
  const cc = String(s.countrycode || '').toUpperCase()
  if (!/^[A-Z]{2}$/.test(cc) || !geoIso.has(cc)) { dropped.country++; continue }
  const name = cleanName(s.name)
  if (name.length < 2 || /^(unknown|null|undefined|test|radio)$/i.test(name)) { dropped.name++; continue }
  const url = streamUrl(s)
  if (!url) { dropped.url++; continue }
  // radio-browser 里不少台把 codec 留成 UNKNOWN，扩展名仍是铁证；按 URL 兜底
  const urlHls = /\.m3u8(?:\?|$)/i.test(url)
  const urlAudio = /\.(?:mp3|aac|m4a|ogg|opus|flac)(?:\?|$)/i.test(url)
  if (!PLAYABLE.test(s.codec || '') && !s.hls && !urlHls && !urlAudio) { dropped.codec++; continue }
  if (seenUrl.has(url)) { dropped.dupUrl++; continue }
  seenUrl.add(url)
  candidates.push({
    uuid: s.stationuuid,
    name,
    cc,
    url,
    codec: (PLAYABLE.test(s.codec || '') ? s.codec : (urlHls || s.hls ? 'HLS' : 'MP3')).toUpperCase(),
    bitrate: kbps(s.bitrate),
    hls: !!s.hls || urlHls,
    tags: String(s.tags || '').split(',').map(t => t.trim()).filter(t => t.length >= 2 && t.length <= 24),
    language: s.language || '',
    languagecodes: s.languagecodes || '',
    state: trimName(s.state),
    homepage: /^https?:\/\//i.test(s.homepage || '') ? s.homepage : '',
    logo: /^https?:\/\//i.test(s.favicon || '') ? s.favicon : '',
    geo: Number.isFinite(s.geo_lat) && Number.isFinite(s.geo_long) && Math.abs(s.geo_lat) <= 85
      ? [s.geo_lat, s.geo_long] : null,
    lastcheckok: s.lastcheckok,
    score: scoreOf(s)
  })
}

// 同一个台在目录里常挂着 64k/128k 两三条记录，按「归一化台名 + 国家」并成一条，
// 线路合起来交给 pickStreams 排。名字太短的（Radio 1）不并，避免误伤当地不同的台
const byKey = new Map()
for (const c of candidates) {
  const key = normName(c.name)
  if (key.length < 6) continue // 太泛的名字留在外面
  const k = key + '|' + c.cc
  const cur = byKey.get(k)
  if (!cur) { byKey.set(k, c); continue }
  cur.urls = cur.urls || [c.url]
  if (!cur.urls.includes(c.url)) cur.urls.push(c.url)
  cur.tags = [...new Set([...cur.tags, ...c.tags])].slice(0, 8)
  if (!cur.logo && c.logo) cur.logo = c.logo
  if (!cur.homepage && c.homepage) cur.homepage = c.homepage
  if (!cur.geo && c.geo) cur.geo = c.geo
  if (!cur.state && c.state) cur.state = c.state
  cur.score = Math.max(cur.score, c.score)
  cur.lastcheckok = cur.lastcheckok || c.lastcheckok
}
const merged = []
const seenMerged = new Set()
for (const c of candidates) {
  const key = normName(c.name)
  if (key.length < 6) { merged.push(c); continue }
  const head = byKey.get(key + '|' + c.cc)
  if (seenMerged.has(head)) continue
  seenMerged.add(head)
  merged.push(head)
}

// 国家配额 + 全局总量
const byCountry = new Map()
for (const c of merged) {
  if (!byCountry.has(c.cc)) byCountry.set(c.cc, [])
  byCountry.get(c.cc).push(c)
}
const chosen = []
for (const [cc, list] of byCountry) {
  list.sort((a, b) => b.score - a.score)
  const cap = CAP_BY[cc] || CAP
  // 每国至少留一台：哪怕全库只剩一个小岛国，也要在地球上有一个点
  chosen.push(...list.slice(0, Math.max(1, cap)))
}
chosen.sort((a, b) => b.score - a.score)
const finalList = chosen.slice(0, CAP_TOTAL)
// 被总量砍掉的小国补回来，保证每个有台的国家至少一个点
const have = new Set(finalList.map(c => c.cc))
for (const [cc, list] of byCountry) {
  if (have.has(cc)) continue
  const top = list.sort((a, b) => b.score - a.score)[0]
  if (top) finalList.push(top)
}
// 全局 15k 按 radio-browser 点击分截断，中文台在这一维上系统性吃亏：
// 修复前 CN 一千多个候选只剩几十个进实测。中文国家和地区在各自国家配额内
// 不再受全局截断影响——反正最终留下的只会是实测可播的
const ZH_GEO = new Set(['CN', 'TW', 'HK', 'MO'])
const finalSet = new Set(finalList)
for (const [cc, list] of byCountry) {
  if (!ZH_GEO.has(cc)) continue
  for (const c of list.slice(0, Math.max(1, CAP_BY[cc] || CAP))) {
    if (finalSet.has(c)) continue
    finalSet.add(c)
    finalList.push(c)
  }
}

// ---------- 落点 ----------
const STOP_WORDS = new Set(['radio', 'fm', 'am', 'live', 'music', 'news', 'network', 'station', 'digital', 'world', 'classic', 'hits', 'sound', 'voice', 'country', 'city', 'esperanza', 'nueva', 'super', 'mega', 'open'])
function cityFromState(cc, state) {
  const m = cityIndex[cc]
  if (!m || !state) return null
  const k = foldName(state)
  const hit = m.get(k)
  return hit ? [hit[0], hit[1], hit[2]] : null
}
function cityFromName(cc, name) {
  const m = cityIndex[cc]
  if (!m) return null
  const words = foldName(name).split(' ').filter(Boolean)
  let best = null
  for (let n = 3; n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      if (n === 1 && (words[i].length < 5 || STOP_WORDS.has(words[i]))) continue
      const hit = m.get(words.slice(i, i + n).join(' '))
      if (hit && (!best || hit[3] > best[3])) best = hit
    }
  }
  return best ? [best[0], best[1], best[2]] : null
}
function nearestCity(cc, lat, lng) {
  const list = citiesTop[cc]
  if (!list || !list.length) return null
  let best = null
  let bd = Infinity
  for (const c of list) {
    const d = (c[0] - lat) ** 2 + ((c[1] - lng) * Math.cos(lat * Math.PI / 180)) ** 2
    if (d < bd) { bd = d; best = c }
  }
  return best && bd < 4 ? [best[0], best[1], best[2]] : null
}

// 中文台落点：台名/省份里的中文地名对得上 GeoNames 城市就落到真实城市，
// 对不上再按国土均匀撒点。radio-browser 里六成台没有坐标，又一律按
// 「国家前 60 大城市」哈希，结果每个大城市都堆出二十来台成一簇
const ZH_CC = new Set(['CN', 'TW', 'HK', 'MO'])
const zhLabel = p => {
  let best = ''
  let pen = 9
  for (const n of p.zh) {
    if (!n || n.length > 6) continue
    let k = /[市縣县區区旗府郡島岛]$/.test(n) ? 2 : 0
    if (/^中国|^中國/.test(n)) k += 3
    if (k < pen || (k === pen && n.length > best.length)) { best = n; pen = k }
  }
  return best || p.name
}
const zhPlaceIndex = new Map() // cc 中文名 → place（同名取人口最大）
const zhAsciiIndex = new Map() // cc fold(拼音名) → place
const zhProvIndex = new Map() // cc fold(省/州别名) → province
const zhByCc = {}
if (zhGeo) {
  const addZhName = (cc, n, p) => {
    const k = cc + ' ' + n
    const cur = zhPlaceIndex.get(k)
    if (!cur || p.pop > cur.pop) zhPlaceIndex.set(k, p)
  }
  for (const p of zhGeo.places) {
    for (const n of p.zh) {
      addZhName(p.cc, n, p)
      // GeoNames 不少城市只收录带后缀的写法（如只有「嘉峪关市」），
      // 台名里却常写「嘉峪关综合广播」，补一个去后缀变体
      const bare = n.replace(/[市縣县區区旗]$/, '')
      if (bare.length >= 2 && bare !== n) addZhName(p.cc, bare, p)
    }
    const k = p.cc + ' ' + foldName(p.ascii)
    const cur = zhAsciiIndex.get(k)
    if (!cur || p.pop > cur.pop) zhAsciiIndex.set(k, p)
    ;(zhByCc[p.cc] = zhByCc[p.cc] || []).push(p)
  }
  for (const p of zhGeo.provinces) {
    for (const a of p.aliases) zhProvIndex.set(p.cc + ' ' + foldName(a), p)
  }
}
function matchProvZh(cc, text) {
  const t = String(text || '')
  let best = null
  for (const p of zhGeo.provinces) {
    if (p.cc !== cc || !t.includes(p.zh)) continue
    if (!best || p.zh.length > best.zh.length) best = p
  }
  return best
}
function matchPlaceZh(cc, text) {
  const runs = String(text || '').match(/[\u4e00-\u9fff]+/g)
  if (!runs) return null
  for (const run of runs) {
    for (let len = Math.min(6, run.length); len >= 2; len--) {
      let best = null
      let win = ''
      for (let i = 0; i + len <= run.length; i++) {
        const w = run.slice(i, i + len)
        const p = zhPlaceIndex.get(cc + ' ' + w)
        if (p && (!best || p.pop > best.pop)) { best = p; win = w }
      }
      if (best) return { p: best, len, window: win }
    }
  }
  return null
}
function matchPlaceAscii(cc, text) {
  const words = foldName(text).split(' ').filter(Boolean)
  let best = null
  for (let n = 3; n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      if (n === 1 && words[i].length < 5) continue
      const p = zhAsciiIndex.get(cc + ' ' + words.slice(i, i + n).join(' '))
      if (p && (!best || p.pop > best.pop)) best = p
    }
    if (best) break
  }
  return best
}
// 返回 { lat, lon, label, scope: city|prov }
function zhLocale(cc, state, name) {
  if (!zhGeo) return null
  const asProv = p => ({ lat: p.lat, lon: p.lon, label: p.zh, scope: 'prov' })
  const st = foldName(state)
  const city = matchPlaceZh(cc, name)
  const prov = matchProvZh(cc, name)
  // 台名里的地名最可信；省份名更长时说明指向全省（如「黑龙江音乐广播」），优先省
  if (city && prov && prov.zh.length > city.len) return asProv(prov)
  if (city) {
    // 标签用命中的原文，去掉行政后缀：「舟山新闻广播」落鞍山还是舟山一目了然
    const label = city.window.replace(/[市縣县區区旗]$/, '')
    return { lat: city.p.lat, lon: city.p.lon, label: label.length >= 2 ? label : zhLabel(city.p), scope: 'city' }
  }
  if (prov) return asProv(prov)
  const py = matchPlaceAscii(cc, name)
  if (py) return { lat: py.lat, lon: py.lon, label: zhLabel(py), scope: 'city' }
  // state 只有明确是城市名时才拿来落城市（如 Dalian）；省名留到最后兜底，
  // 不然「常州交通广播」会被州省标签吞掉
  if (st) {
    const c = zhAsciiIndex.get(cc + ' ' + st)
    if (c) return { lat: c.lat, lon: c.lon, label: zhLabel(c), scope: 'city' }
    const p = zhProvIndex.get(cc + ' ' + st)
    if (p) return asProv(p)
  }
  return null
}
function nearestZhCity(cc, lat, lng) {
  const list = zhByCc[cc]
  if (!list) return null
  let best = null
  let bd = Infinity
  for (const c of list) {
    const d = (c.lat - lat) ** 2 + ((c.lon - lng) * Math.cos(lat * Math.PI / 180)) ** 2
    if (d < bd) { bd = d; best = c }
  }
  return best && bd < 9 ? best : null
}

// 没有坐标也认不出城市的台：在国土多边形内确定性地均匀撒点，
// 用 uuid 播种，重建多少次落点都一样
const hash32 = s => {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}
const mulberry32 = a => () => {
  a = (a + 0x6D2B79F5) | 0
  let t = Math.imul(a ^ (a >>> 15), 1 | a)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const boxCache = new Map()
function scatterCountry(c) {
  const world = byIso[c.cc]
  const rings = world && world.rings
  if (!rings || !rings.length) return null
  let box = boxCache.get(c.cc)
  if (!box) {
    box = [Infinity, Infinity, -Infinity, -Infinity]
    for (const ring of rings) {
      for (const [lo, la] of ring) {
        if (lo < box[0]) box[0] = lo
        if (la < box[1]) box[1] = la
        if (lo > box[2]) box[2] = lo
        if (la > box[3]) box[3] = la
      }
    }
    boxCache.set(c.cc, box)
  }
  const rnd = mulberry32(hash32(c.cc + ':' + c.uuid))
  for (let i = 0; i < 320; i++) {
    const lo = box[0] + rnd() * (box[2] - box[0])
    const la = box[1] + rnd() * (box[3] - box[1])
    if (inLand(rings, lo, la)) return [la, lo]
  }
  return null
}

const placed = []
for (const c of finalList) {
  const world = byIso[c.cc]
  const rings = world && world.rings
  let base = null
  let place = ''
  let scope = 'city'
  if (c.geo) {
    // 用户提交的坐标会掉进海里；先在国境内找最近的陆地点，找不到就按城市兜底
    const la0 = c.geo[0]
    const lo0 = c.geo[1]
    if (inLand(rings, lo0, la0)) {
      base = [la0, lo0]
      const near = nearestCity(c.cc, la0, lo0)
      place = near ? near[2] : (c.state || world.name)
    }
  }
  if (!base && ZH_CC.has(c.cc)) {
    const hit = zhLocale(c.cc, c.state, c.name)
    if (hit) {
      base = [hit.lat, hit.lon]
      place = hit.label
      // 港澳地界太小，普通城市级撒点能散到珠海/深圳去
      scope = (c.cc === 'HK' || c.cc === 'MO') ? 'tiny' : hit.scope
    }
  }
  if (!base) {
    const cs = cityFromState(c.cc, c.state) || cityFromName(c.cc, c.name)
    if (cs) {
      base = [cs[0], cs[1]]
      place = cs[2]
    }
  }
  if (!base && world) {
    if (c.cc === 'HK' || c.cc === 'MO') {
      // 港澳没有独立轮廓（借大陆多边形），散点锚回本地，撒到内地就离谱了
      const p = zhProvIndex.get(c.cc + ' ' + foldName(c.cc === 'HK' ? 'Hong Kong' : 'Macau'))
      base = [p ? p.lat : 22.3193, p ? p.lon : 114.1694]
      place = p ? p.zh : world.name
      scope = 'tiny'
    } else {
      const sc = scatterCountry(c)
      if (sc) {
        base = sc
        scope = 'spread'
        if (ZH_CC.has(c.cc)) {
          const near = nearestZhCity(c.cc, sc[0], sc[1])
          place = near ? zhLabel(near) : world.name
        } else {
          const near = nearestCity(c.cc, sc[0], sc[1])
          place = near ? near[2] : (c.state || world.name)
        }
      } else {
        base = [world.centroid[1], world.centroid[0]]
        place = c.state || world.name
      }
    }
  }
  if (!base) continue
  let la
  let lo
  if (scope === 'spread') {
    la = Math.round(base[0] * 1000) / 1000
    lo = Math.round(base[1] * 1000) / 1000
  } else if (scope === 'tiny') {
    const r = tinyScatter(base, c.cc + ':' + scope + ':' + (place || ''), 0.012, c.cc === 'MO' ? 0.06 : 0.14)
    la = r[0]
    lo = r[1]
  } else {
    const [step, cap] = scope === 'prov' ? [0.2, 1.8] : [0.08, 0.7]
    const r = landScatter(base, rings, c.cc + ':' + scope + ':' + (place || ''), step, cap)
    la = r[0]
    lo = r[1]
  }
  c.lat = la
  c.lng = lo
  c.place = place || (world ? world.name : c.cc)
  placed.push(c)
}

// ---------- 可播性排名 ----------
const GRACE_H = Number(process.env.GRACE_H || 72)
const NOW = Date.now()
const MAX_LINES = Number(process.env.MAX_LINES || 3)
const DEAD_KEEP = Number(process.env.DEAD_KEEP || 1)
function lineScore(url, bitrate) {
  const m = measured && measured[url]
  if (!m) return { dead: false, rank: 1, rt: false, ttfb: 9999, head: 0, note: '', flaky: false, slow: false }
  if (!m.live) {
    // 偶发失败（超时/被重置）保留一次缓冲：源站抖一下不该让台掉出「可播」
    if (m.lastLive && (m.strikes || 1) <= 1 && NOW - m.lastLive.at < GRACE_H * 3600e3) {
      return { dead: false, rank: 2, rt: !!m.lastLive.rt, ttfb: m.ttfb || 9999, head: 0, note: m.note || '', flaky: true, slow: false }
    }
    return { dead: !m.transient, rank: 0, rt: false, ttfb: m.ttfb || 9999, head: 0, note: m.note || '', flaky: false, slow: false }
  }
  const head = bitrate && m.thr ? m.thr * 8 / bitrate : 0
  // 实测吞吐跑不满实时码率的大半 = 起播慢，前端据此放宽启动超时；
  // 码率未知（0）时按 64kbps 的底线算。蜻蜓系是已知涓流源：2.5 秒的
  // 探测窗口常撞上它的初始突发，吞吐量不准，直接按慢线处理
  const need = Math.max(6, (Number(bitrate) || 0) / 8)
  const trickle = /^https?:\/\/l(?:http(?:-hw)?|s)\.(?:qingting\.fm|qtfm\.cn)\//i.test(url)
  const slow = trickle || ((Number(m.thr) || 0) > 0 && Number(m.thr) < need * 0.9)
  return { dead: false, rank: 2, rt: !!m.rt, ttfb: m.ttfb || 9999, head, note: '', flaky: false, slow }
}
const WHY = [
  [/ENOTFOUND|getaddrinfo|EAI_AGAIN|域名/i, 'dns'],
  [/40[13]|404|网页|HTML|清单不是|不是媒体|防盗链/i, 'sig'],
  [/./, 'net']
]
const whyOf = note => {
  for (const [re, k] of WHY) if (re.test(note)) return k
  return 'sig'
}
const hostOf = u => { try { return new URL(u).hostname } catch { return u } }

function pickStreams(c) {
  const urls = new Set()
  const list = []
  for (const u of c.urls || [c.url]) {
    if (!u || urls.has(u)) continue
    urls.add(u)
    list.push(u)
  }
  const scored = list.map(u => ({ u, v: lineScore(u, c.bitrate) }))
  const alive = scored.filter(x => !x.v.dead)
  alive.sort((a, b) => (b.v.rank - a.v.rank) || (Number(b.v.rt) - Number(a.v.rt)) || (b.v.head - a.v.head) || (a.v.ttfb - b.v.ttfb))
  let pool = alive
  if (alive.some(x => x.v.rank === 2)) pool = [...alive.filter(x => x.v.rank > 0), ...alive.filter(x => x.v.rank === 0).slice(0, DEAD_KEEP)]
  // 备用线分散到不同主机，免得一个 CDN 挂了三条全灭
  const top = []
  const hosts = new Set()
  for (const x of pool) {
    if (top.length >= MAX_LINES) break
    const h = hostOf(x.u)
    if (!hosts.has(h)) { hosts.add(h); top.push(x) }
  }
  for (const x of pool) {
    if (top.length >= MAX_LINES) break
    if (!top.includes(x)) top.push(x)
  }
  const proven = top.some(x => x.v.rank === 2)
  const flaky = proven && top.some(x => x.v.flaky)
  // 合并进来的备用线不一定跟主记录同格式：能看出扩展名的按扩展名判，
  // 看不出的（/live?type=hls）才退回台级标记
  const hlsOf = u => /\.m3u8(?:$|\?)/i.test(u)
    ? true
    : (/\.(?:mp3|aac|ogg|opus|flac)(?:$|\?)/i.test(u) ? false : c.hls)
  const streams = top.map(x => ({
    url: x.u,
    codec: c.codec,
    bitrate: c.bitrate,
    hls: hlsOf(x.u),
    ...(x.v.rank === 2 ? { rt: x.v.rt } : {}),
    ...(x.v.slow ? { slow: true } : {})
  }))
  const votes = {}
  if (!proven) {
    for (const u of list) {
      const m = measured && measured[u]
      if (!m || m.live) continue
      const k = whyOf(m.note || '')
      votes[k] = (votes[k] || 0) + 1
    }
    if (!Object.keys(votes).length) votes.unk = 1
  }
  const dead = proven ? '' : Object.keys(votes).sort((a, b) => (votes[b] - votes[a]))[0]
  return { proven, flaky, dead, streams }
}

// ---------- 档位 / 分组 / 输出 ----------
const out = []
const tierSeen = new Map()
for (const c of placed) {
  const { proven, flaky, dead, streams } = pickStreams(c)
  if (!streams.length) continue
  const tags = [...new Set(c.tags.map(t => t.toLowerCase()))].slice(0, 5)
  const rank = (tierSeen.get(c.cc) || 0)
  tierSeen.set(c.cc, rank + 1)
  const zh = isZh(c, c.cc)
  out.push({
    id: c.uuid,
    name: c.name,
    group: pickGroup(tags, c.name),
    zh,
    country: c.cc,
    flag: flagOf(c.cc),
    place: c.place,
    tags,
    logo: c.logo,
    homepage: c.homepage,
    lat: c.lat,
    lng: c.lng,
    streams,
    proven,
    ...(dead ? { dead } : {}),
    ...(flaky ? { flaky: true } : {}),
    tier: rank < 2 ? 1 : rank < 14 ? 2 : 3
  })
}

// 排序：可播的、大台在前；同档按热度
const groupRank = { news: 0, music: 1, talk: 2, sports: 3, other: 4 }
out.sort((a, b) => (Number(b.proven) - Number(a.proven)) || (a.tier - b.tier) || (groupRank[a.group] - groupRank[b.group]) || a.name.localeCompare(b.name))

fs.mkdirSync(OUT, { recursive: true })
// 重建时服务可能正在读这两份数据：先写临时文件再改名，读者永远看到完整 JSON
const tmpWorld = path.join(OUT, 'world.json.tmp')
fs.copyFileSync('tools/geo/world.json', tmpWorld)
fs.renameSync(tmpWorld, path.join(OUT, 'world.json'))
const tmpStations = path.join(OUT, 'stations.json.tmp')
fs.writeFileSync(tmpStations, JSON.stringify(out))
fs.renameSync(tmpStations, path.join(OUT, 'stations.json'))

const stats = {
  stations: out.length,
  proven: out.filter(s => s.proven).length,
  flaky: out.filter(s => s.flaky).length,
  zh: out.filter(s => s.zh).length,
  groups: Object.fromEntries(['music', 'news', 'talk', 'sports', 'other'].map(g => [g, out.filter(s => s.group === g).length])),
  tiers: [1, 2, 3].map(t => out.filter(s => s.tier === t).length),
  lines: out.reduce((a, s) => a + s.streams.length, 0),
  countries: new Set(out.map(s => s.country)).size,
  dead: Object.fromEntries(['dns', 'sig', 'net', 'remote', 'unk'].map(k => [k, out.filter(s => s.dead === k).length]))
}
console.log('剔除统计', dropped)
console.log('候选合并', merged.length, '→ 配额入选', finalList.length, '→ 有效落点', placed.length)
console.log('stations.json', (fs.statSync(path.join(OUT, 'stations.json')).size / 1048576).toFixed(2) + 'MB')
console.log(stats)
console.log('示例', out.slice(0, 5).map(s => `${s.name}@${s.place}(${s.country})`).join(' | '))
