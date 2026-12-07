// 每日同步：radio-browser 全量目录 → 预打包 → 实测补测 → 重建前端数据。
//
//   node tools/daily-sync.mjs                     正常一轮（探针预算 90 分钟）
//   node tools/daily-sync.mjs --skip-probe        只换目录重建，不跑探针
//   PROBE_BUDGET=1800 node tools/daily-sync.mjs   缩短探针预算
//
// 任一步挂了就不重建数据：public/data 里留着上一次的好结果，
// 界面不会出现「源没了」的空星球。探针中断不拦重建，缓存里已有的结论照样能用。
import { spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const LOG = path.join(ROOT, '.tmp-research', 'sync-log.jsonl')
const BUDGET = Number(process.env.PROBE_BUDGET || 5400)
const SKIP_PROBE = process.argv.includes('--skip-probe')

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function run(name, args, env = {}) {
  const t0 = Date.now()
  console.log(`\n===== ${name}  node ${args.join(' ')}`)
  const out = []
  const code = await new Promise(res => {
    const p = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env } })
    const grab = buf => { const s = String(buf).replace(/\r/g, ''); process.stdout.write(s); out.push(s) }
    p.stdout.on('data', grab)
    p.stderr.on('data', grab)
    p.on('error', () => res(-1))
    p.on('close', res)
  })
  const secs = Math.round((Date.now() - t0) / 1000)
  console.log(`----- ${name} 退出码 ${code}，用时 ${secs}s`)
  return { name, code, secs, tail: out.join('').split('\n').filter(x => x.trim()).slice(-3).join(' | ').slice(0, 300) }
}

function shipped() {
  try {
    const st = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/stations.json'), 'utf8'))
    return {
      stations: st.length,
      proven: st.filter(s => s.proven).length,
      smooth: st.filter(s => s.streams[0]?.rt === true).length,
      flaky: st.filter(s => s.flaky).length
    }
  } catch {
    return { stations: 0, proven: 0, smooth: 0, flaky: 0 }
  }
}

const before = shipped()
fs.mkdirSync(path.dirname(LOG), { recursive: true })
const steps = []
let halt = ''

steps.push(await run('电台目录', ['tools/fetch-radio-browser.mjs'], { FETCH_REFRESH: '1' }))
if (steps.at(-1).code !== 0) halt = 'radio-browser 没抓下来'

if (!halt && !SKIP_PROBE) {
  // 探针只认 stations.json 里在册的线路，先打一版包让新目录进入待测池。
  // 这一版包挂了就不测了，别拿半截数据去探
  steps.push(await run('预打包', ['tools/build-data.mjs']))
  if (steps.at(-1).code !== 0) halt = '预打包失败'
}

if (!halt && !SKIP_PROBE) {
  // 预算卡在计划任务上限内；缓存边跑边落盘，中断也不白测
  steps.push(await run('实测补测', ['tools/probe-streams.mjs', `--budget=${BUDGET}`]))
  if (steps.at(-1).code !== 0) console.log('探针没跑完，直接拿现有实测结果重建')
}

steps.push(await run('重建数据', ['tools/build-data.mjs']))
if (steps.at(-1).code !== 0) halt = '重建失败，界面继续用旧数据'

const after = shipped()
const rec = {
  at: new Date().toISOString(),
  ok: !halt && steps.every(s => s.code === 0),
  台数: `${before.stations} → ${after.stations}`,
  实测能播: `${before.proven} → ${after.proven}`,
  顺播: `${before.smooth} → ${after.smooth}`,
  缓冲撑住: `${before.flaky} → ${after.flaky}`,
  分钟: Math.round(steps.reduce((a, s) => a + s.secs, 0) / 60),
  halt,
  steps: steps.map(({ name, code, secs, tail }) => ({ name, code, secs, tail }))
}
fs.appendFileSync(LOG, JSON.stringify(rec) + '\n')
console.log(`\n同步${rec.ok ? '完成' : '未完全成功'}：台数 ${rec.台数}，实测能播 ${rec.实测能播}，顺播 ${rec.顺播}，靠一次失败缓冲撑住 ${rec.缓冲撑住}，共 ${rec.分钟} 分钟${halt ? '（' + halt + '）' : ''}`)
console.log(`流水账追加到 ${path.relative(ROOT, LOG)}`)
await sleep(50)
process.exit(rec.ok ? 0 : 1)
