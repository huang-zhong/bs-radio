// 服务进程内的定时同步：启动后排队，每天 SYNC_AT（默认 03:40）拉起一轮 daily-sync。
//
//   node tools/auto-sync.mjs        单独跑一个调度进程（前台）
//   NOSYNC=1                        关掉定时同步
import { spawn } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const DIR = path.join(ROOT, '.tmp-research')
const LOG = path.join(DIR, 'sync-log.jsonl')
const OUT = path.join(DIR, 'sync-cron.log')
const LOCK = path.join(DIR, 'sync.lock')
const [AT_H, AT_M] = (process.env.SYNC_AT || '03:40').split(':').map(Number)
// 服务重启时如果上一轮成功同步已经超过这么久，30 秒后补一轮
const CATCHUP_H = Number(process.env.SYNC_CATCHUP_H ?? 30)
const STALE_LOCK_MS = 4 * 3600e3

let started = false
let child = null
let timer = null

const nextAt = () => {
  const d = new Date()
  d.setHours(AT_H, AT_M, 0, 0)
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1)
  return d
}

const lastOk = () => {
  try {
    const lines = fs.readFileSync(LOG, 'utf8').trim().split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
      const r = JSON.parse(lines[i])
      if (r.ok) return Date.parse(r.at) || 0
    }
  } catch { /* 还没跑过任何一轮 */ }
  return 0
}

const locked = () => {
  try {
    return Date.now() - fs.statSync(LOCK).mtimeMs < STALE_LOCK_MS
  } catch {
    return false
  }
}

const tick = () => {
  clearTimeout(timer)
  const at = nextAt()
  console.log(`[sync] 下一轮 ${at.toLocaleString()}`)
  timer = setTimeout(run, at.getTime() - Date.now())
  if (timer.unref) timer.unref()
}

function run() {
  clearTimeout(timer)
  if (child) {
    console.log('[sync] 上一轮还在跑，跳过这次')
    tick()
    return
  }
  if (locked()) {
    console.log('[sync] 检测到别的实例正在同步（sync.lock），跳过这次')
    tick()
    return
  }
  fs.mkdirSync(DIR, { recursive: true })
  const stamp = new Date().toISOString()
  let fd = -1
  try {
    fd = fs.openSync(OUT, 'a')
    fs.writeSync(fd, `\n===== ${stamp} 由服务进程定时触发\n`)
  } catch (e) {
    console.log(`[sync] 日志 ${path.basename(OUT)} 打不开（${e.code}），本轮子进程输出丢弃，照常跑`)
  }
  fs.writeFileSync(LOCK, stamp)
  const p = spawn(process.execPath, ['tools/daily-sync.mjs'], {
    cwd: ROOT,
    detached: true,
    windowsHide: true,
    stdio: fd >= 0 ? ['ignore', fd, fd] : 'ignore'
  })
  child = p
  let finished = false
  const finish = () => {
    if (finished) return
    finished = true
    child = null
    try { fs.closeSync(fd) } catch { /* 已经关过 */ }
    fs.rmSync(LOCK, { force: true })
    tick()
  }
  p.on('error', e => {
    console.error('[sync] 起不来:', e.message)
    finish()
  })
  p.on('close', code => {
    console.log(`[sync] 本轮结束，退出码 ${code}，日志 ${path.relative(ROOT, OUT)}`)
    finish()
  })
  p.unref()
  console.log(`[sync] 开始同步，输出追加到 ${path.relative(ROOT, OUT)}`)
}

export function startAutoSync() {
  if (started) return
  if (process.env.NOSYNC === '1') {
    console.log('[sync] NOSYNC=1，定时同步已关闭')
    return
  }
  started = true
  const gap = Date.now() - lastOk()
  if (CATCHUP_H > 0 && gap > CATCHUP_H * 3600e3) {
    const h = gap ? Math.round(gap / 3600e3) : '∞'
    console.log(`[sync] 上次成功同步距今 ${h} 小时，30 秒后补一轮`)
    timer = setTimeout(run, 30e3)
    if (timer.unref) timer.unref()
  } else {
    tick()
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startAutoSync()
  if (!started) process.exit(0)
  process.stdin.resume()
  const keep = setInterval(() => {}, 1 << 30)
  process.on('SIGINT', () => {
    clearInterval(keep)
    process.exit(0)
  })
}
