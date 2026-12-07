// 从 GeoNames cities15000（CC BY 4.0）提取中文城市词典，供 build-data 落点使用。
// 数据准备：
//   curl -O https://download.geonames.org/export/dump/cities15000.zip
//   curl -O https://download.geonames.org/export/dump/admin1CodesASCII.txt
//   解压 cities15000.zip 后执行 node tools/gen-zh-cities.mjs [cities文件] [admin1文件]
import fs from 'node:fs'
import path from 'node:path'

const SRC = process.argv[2] || '.tmp-research/geonames/cities15000.txt'
const ADMIN = process.argv[3] || '.tmp-research/geonames/admin1.txt'
const OUT = 'tools/geo/cn-cities.json'

const ZH_GEO = new Set(['CN', 'TW', 'HK', 'MO'])
const ZH_RE = /^[\u4e00-\u9fff]{2,8}$/

// 省名中文 + 旧拼法别名（radio-browser 的 state 里大量威妥玛拼法）
const PROV = {
  Anhui: ['安徽', ['anhwei']],
  Zhejiang: ['浙江', ['chekiang']],
  Jiangxi: ['江西', ['kiangsi']],
  Jiangsu: ['江苏', ['kiangsu']],
  Jilin: ['吉林', ['kirin']],
  Qinghai: ['青海', ['tsinghai']],
  Fujian: ['福建', ['fukien']],
  Heilongjiang: ['黑龙江', ['heilungkiang']],
  Henan: ['河南', ['honan']],
  Hebei: ['河北', ['hopeh', 'hopei']],
  Hunan: ['湖南', []],
  Hubei: ['湖北', ['hupeh', 'hupei']],
  Xinjiang: ['新疆', ['sinkiang']],
  Tibet: ['西藏', ['xizang']],
  Gansu: ['甘肃', ['kansu']],
  Guangxi: ['广西', ['kwangsi']],
  Guizhou: ['贵州', ['kweichow']],
  Liaoning: ['辽宁', []],
  'Inner Mongolia': ['内蒙古', ['nei mongol']],
  Ningxia: ['宁夏', ['ningsia']],
  Beijing: ['北京', ['peking']],
  Shanghai: ['上海', []],
  Shanxi: ['山西', ['shansi']],
  Shandong: ['山东', ['shantung']],
  Shaanxi: ['陕西', ['shensi']],
  Tianjin: ['天津', ['tientsin']],
  Yunnan: ['云南', []],
  Guangdong: ['广东', ['kwangtung', 'canton']],
  Hainan: ['海南', []],
  Sichuan: ['四川', ['szechwan', 'szechuan']],
  Chongqing: ['重庆', ['chungking']]
}
const CITY_REGIONS = {
  TW: ['Taiwan', '台湾', ['taiwan', 'formosa']],
  HK: ['Hong Kong', '香港', ['hongkong', 'hong kong']],
  MO: ['Macau', '澳门', ['macau', 'macao']]
}

const admin1 = new Map()
for (const ln of fs.readFileSync(ADMIN, 'utf8').split('\n')) {
  if (!ln.trim()) continue
  const [code, name] = ln.split('\t')
  if (code.startsWith('CN.')) admin1.set(code, name)
}

const fold = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()

const places = []
for (const ln of fs.readFileSync(SRC, 'utf8').split('\n')) {
  if (!ln.trim()) continue
  const f = ln.split('\t')
  const cc = f[8]
  if (!ZH_GEO.has(cc)) continue
  const pop = Number(f[14]) || 0
  if (pop < 100000 && !/^PPLA/.test(f[7])) continue
  const zh = [...new Set(f[3].split(',').filter(t => ZH_RE.test(t)))]
  const a1 = cc === 'CN' ? (admin1.get('CN.' + f[10]) || '') : (CITY_REGIONS[cc][0])
  places.push({
    cc, name: f[1], ascii: f[2], zh,
    lat: Math.round(Number(f[4]) * 1e4) / 1e4,
    lon: Math.round(Number(f[5]) * 1e4) / 1e4,
    pop, a1
  })
}

// 省/特别行政区锚点：取辖区内人口最多的城市
const provinces = []
const byRegion = {}
for (const p of places) (byRegion[p.a1] = byRegion[p.a1] || []).push(p)
for (const [en, [zh, alias]] of Object.entries(PROV)) {
  const list = byRegion[en] || []
  if (!list.length) continue
  const top = list.reduce((a, b) => (b.pop > a.pop ? b : a))
  provinces.push({
    cc: 'CN', en, zh,
    aliases: [fold(en), ...alias.map(fold)],
    lat: top.lat, lon: top.lon
  })
}
for (const [cc, [en, zh, alias]] of Object.entries(CITY_REGIONS)) {
  const list = byRegion[en] || []
  if (!list.length) continue
  const top = list.reduce((a, b) => (b.pop > a.pop ? b : a))
  provinces.push({ cc, en, zh, aliases: [fold(en), ...alias.map(fold)], lat: top.lat, lon: top.lon })
}

fs.mkdirSync(path.dirname(OUT), { recursive: true })
fs.writeFileSync(OUT, JSON.stringify({ source: 'GeoNames cities15000 (CC BY 4.0)', places, provinces }))
console.log('places', places.length, 'provinces', provinces.length, '->', OUT)
