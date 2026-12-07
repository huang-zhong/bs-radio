import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'

const HLS_MIME = 'application/vnd.apple.mpegurl'
const VOL_KEY = 'bs-radio:volume'
let HlsCtor = null
let hlsLoadFailed = false

// 跨源流必须由 /proxy 转发（源站几乎不发 CORS 头），UA/ref 也交给代理带上
export function sourceUrl(s) {
  let u
  try { u = new URL(s.url, window.location.href) } catch (e) { return '' }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
  if (u.origin === window.location.origin) return u.href
  const q = new URLSearchParams({ u: s.url })
  if (s.ua) q.set('ua', s.ua)
  if (s.ref) q.set('ref', s.ref)
  return '/proxy?' + q.toString()
}

// 走 /proxy 时真实地址是 urlencode 进 u 参数的，直接拿整串去匹配会把
// 「.m3u8?auth=xxx」看成「.m3u8%3Fauth%3Dxxx」而漏判；带查询串的 HLS 源一旦被
// 当成普通直链交给 <audio>，Chromium 只会一声不吭地停在原地
const isM3u8 = u => {
  const m = /[?&]u=([^&]+)/.exec(u || '')
  const target = m ? decodeURIComponent(m[1]) : (u || '')
  return /\.m3u8(?:$|\?)/i.test(target)
}

const savedVolume = () => {
  const raw = localStorage.getItem(VOL_KEY)
  if (raw == null) return 0.8
  const x = Number(raw)
  return Number.isFinite(x) && x >= 0 && x <= 1 ? x : 0.8
}

// currentSrc 永远是绝对地址，拿 /proxy?... 去比会永远不相等，
// 真断了也当成「旧引擎在报错」，只能干等启动超时
const absUrl = u => {
  try { return new URL(u, window.location.href).href } catch (e) { return u }
}

export function usePlayer() {
  const audioEl = shallowRef(null)
  const station = shallowRef(null)
  const status = ref('idle') // idle | loading | playing | paused | error
  const message = ref('')
  const fatal = ref('')
  const line = ref(0)
  const volume = ref(savedVolume())
  const muted = ref(false)

  let hls = null
  let token = 0
  let reason = ''
  let mediaRetries = 0
  // 换台瞬间旧引擎拆 MediaSource 会在元素上冒一个 error 事件；那会儿新的 hls
  // 实例可能还没建好（动态 import 是异步的），单看 hls 是否为 null 会把它当成
  // 「新线路加载失败」，连健康的新台都直接报「线路都试过了」
  let engineMode = '' // hls | direct
  let directUrl = ''
  let mountAt = 0
  // 直播源断流是常态，先原地重连几次再考虑换线路；按线路计数，换线路等于重新给机会
  const NET_RETRY = 2
  let netRetries = 0
  let netRetryLine = -1
  // 挂载后迟迟不出声就先自己换线，报错比干等强；实测跑不满码率的涓流源放宽一档
  const START_MS = 18000
  const START_SLOW_MS = 32000
  let startTimer = 0

  // 真实频谱：AudioContext 一律在用户手势（点台/展开舞台）里创建，自动播放策略才不会把它挂起
  let actx = null
  let analyser = null
  let srcNode = null
  let freqBuf = null

  const lineCount = computed(() => (station.value ? station.value.streams.length : 0))
  const playing = computed(() => status.value === 'playing')

  const ensureAnalyser = () => {
    const el = audioEl.value
    if (!el) return null
    if (analyser) {
      if (actx && actx.state === 'suspended') actx.resume().catch(() => {})
      return analyser
    }
    const AC = window.AudioContext || window.webkitAudioContext
    if (!AC) return null
    try {
      actx = new AC()
      analyser = actx.createAnalyser()
      analyser.fftSize = 256
      analyser.smoothingTimeConstant = 0.82
      srcNode = actx.createMediaElementSource(el)
      srcNode.connect(analyser)
      analyser.connect(actx.destination)
      freqBuf = new Uint8Array(analyser.frequencyBinCount)
    } catch (e) {
      // 分析器接不上不能连累播放：把已建的节点拆掉，声音继续走元素直出
      try { if (srcNode) srcNode.disconnect(); if (actx) actx.close() } catch (e2) { /* 拆不掉也只能算了 */ }
      actx = null
      analyser = null
      srcNode = null
      freqBuf = null
      return null
    }
    if (actx.state === 'suspended') actx.resume().catch(() => {})
    return analyser
  }

  // 返回实际填入的频点数；0 表示当前拿不到真实数据（分析器没建/被挂起）
  const getSpectrum = target => {
    if (!analyser || !freqBuf || !target) return 0
    if (actx && actx.state !== 'running') return 0
    analyser.getByteFrequencyData(freqBuf)
    const n = Math.min(target.length, freqBuf.length)
    target.set(freqBuf.subarray(0, n))
    return n
  }

  function clearStartTimer() {
    if (startTimer) { clearTimeout(startTimer); startTimer = 0 }
  }

  function watchStart(my, slow) {
    clearStartTimer()
    startTimer = setTimeout(() => {
      startTimer = 0
      if (my !== token || status.value === 'playing' || status.value === 'error') return
      advance('响应太慢')
    }, slow ? START_SLOW_MS : START_MS)
  }

  function destroyEngine() {
    clearStartTimer()
    if (hls) { hls.destroy(); hls = null }
    mediaRetries = 0
  }

  // my 是本次挂载的令牌：换台/换线路/失败之后，旧 play() 的拒绝不该再改状态
  function attemptPlay(my, left = 2) {
    const v = audioEl.value
    if (!v) return
    const p = v.play()
    if (!p || !p.catch) return
    p.catch(err => {
      if (my !== token) return
      const name = err && err.name
      if (name === 'AbortError') { // 被 load() 打断，等缓冲就绪后再推一把
        if (left > 0) setTimeout(() => { if (my === token) attemptPlay(my, left - 1) }, 500)
        return
      }
      if (name === 'NotAllowedError') {
        muted.value = true
        v.muted = true
        v.play().catch(() => advance('浏览器拒绝播放'))
        return
      }
      advance('播放器无法启动')
    })
  }

  function fail(msg) {
    token += 1
    destroyEngine()
    status.value = 'error'
    message.value = msg
  }

  // 当前线路失败：还有备用线路就自动顺延，全试完才报错
  function advance(why) {
    reason = why
    const st = station.value
    const next = line.value + 1
    if (st && next < st.streams.length) {
      line.value = next
      mount(`第 ${next} 条线路${why}，正在换到第 ${next + 1} 条`)
      return
    }
    const n = st ? st.streams.length : 1
    fail(n > 1 ? `${n} 条线路都试过了：${reason}` : reason)
  }

  async function mount(note = '') {
    const st = station.value
    const v = audioEl.value
    if (!st || !v) return
    const s = st.streams[line.value]
    const slow = !!(s && s.slow)
    const url = s ? sourceUrl(s) : ''
    destroyEngine()
    token += 1
    const my = token
    mountAt = Date.now()
    status.value = 'loading'
    // 探针量过这条线跑不满码率：先说实话，别让用户以为在正常加载
    message.value = note || (s && s.slow
      ? '源站较慢，起播可能要等十几秒'
      : (s && s.rt === false ? '这条线路实测带宽不足，可能一直缓冲' : ''))
    reason = ''
    fatal.value = ''
    if (!url) return fail('线路地址不可用')

    v.muted = muted.value
    v.volume = volume.value

    if (isM3u8(url) || (s && s.hls)) {
      engineMode = 'hls'
      if (hlsLoadFailed) {
        if (v.canPlayType(HLS_MIME)) { engineMode = 'direct'; directUrl = absUrl(url); v.src = url; attemptPlay(my); watchStart(my, slow); return }
        return fail('hls.js 未能加载，且浏览器不能原生播放 HLS')
      }
      let Hls = HlsCtor
      if (!Hls) {
        try {
          const m = await import('hls.js')
          Hls = m.default || m.Hls
          HlsCtor = Hls
        } catch (e) {
          hlsLoadFailed = true
          if (v.canPlayType(HLS_MIME)) { engineMode = 'direct'; directUrl = absUrl(url); v.src = url; attemptPlay(my); watchStart(my, slow); return }
          return fail('hls.js 未能加载，且浏览器不能原生播放 HLS')
        }
      }
      if (my !== token) return
      // Chromium 会把 mpegurl 报成 canPlayType="maybe" 却根本放不出来，
      // 所以只要 MSE 可用就一律走 hls.js，原生 HLS 只留给没有 MSE 的浏览器
      if (!Hls.isSupported()) {
        if (v.canPlayType(HLS_MIME)) { engineMode = 'direct'; directUrl = absUrl(url); v.src = url; attemptPlay(my); watchStart(my, slow); return }
        return fail('浏览器既不支持 MSE，也无法原生播放 HLS')
      }

      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 30,
        maxBufferLength: 15,
        liveSyncDurationCount: 3,
        // 死镜像的挂起要早点判负，好顺延到下一条线路
        manifestLoadingTimeOut: 10000,
        manifestLoadingMaxRetry: 0,
        levelLoadingTimeOut: 12000,
        levelLoadingMaxRetry: 2,
        fragLoadingTimeOut: 20000,
        fragLoadingMaxRetry: 2
      })
      hls.attachMedia(v)
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (my !== token) return
        attemptPlay(my)
        watchStart(my, slow)
      })
      hls.on(Hls.Events.ERROR, (e, data) => { if (my === token) onHlsError(data, my) })
      hls.loadSource(url)
      return
    }

    return fallbackDirect(v, url, my, slow)
  }

  // MP3/AAC/OGG 直链交给浏览器自己加载
  function fallbackDirect(v, url, my, slow) {
    engineMode = 'direct'
    directUrl = absUrl(url)
    v.src = url
    watchStart(my, slow)
    // preload="none" 时只有 play() 才会真正发起请求；等 loadedmetadata 再播
    // 等于永远等不到（元素自己不会去拉流）。这里立即推一把，listener 只作兜底
    attemptPlay(my)
    v.addEventListener('loadedmetadata', () => { if (my === token) attemptPlay(my) }, { once: true })
  }

  // 恢复动作要落在「还活着的那个实例」上：换台/换线路之后旧的延时不能再生效
  function reloadAfter(delay, my) {
    const eng = hls
    setTimeout(() => {
      if (eng !== hls || my !== token || !audioEl.value) return
      eng.startLoad()
      attemptPlay(my)
    }, delay)
  }

  function onHlsError(data, my) {
    const T = HlsCtor.ErrorTypes
    // 非致命错误（卡顿、轻微解码问题）hls.js 自己会重试，这里再插一手反而不停重置
    if (!data.fatal) return
    fatal.value = `${data.type}/${data.details}`
    if (data.type === T.MEDIA_ERROR && mediaRetries < 2) {
      mediaRetries += 1
      hls.recoverMediaError()
      reloadAfter(400, my)
      return
    }
    if (data.type === T.NETWORK_ERROR) {
      const d = data.details
      if (line.value !== netRetryLine) { netRetryLine = line.value; netRetries = 0 }
      // 播到一半断的流，换线路往往同样断；先让 hls 自己接着拉
      if (netRetries < NET_RETRY) {
        netRetries += 1
        status.value = 'loading'
        message.value = `源站连接中断，正在重连（${netRetries}/${NET_RETRY}）`
        reloadAfter(1500, my)
        return
      }
      advance(d === 'manifestLoadError' || d === 'manifestLoadTimeOut'
        ? '拉不到播放清单（可能已失效或需要防盗链签名）'
        : '与源站连接中断')
      return
    }
    advance(data.details === 'internalException' ? '播放内核异常' : '无法解码该流')
  }

  function playStation(st) {
    if (!st || !st.streams || !st.streams.length) return
    ensureAnalyser()
    station.value = st
    line.value = 0
    // 换台等于重新给机会；不清零的话，新台第 0 条线会继承上一台的重试计数
    netRetryLine = -1
    netRetries = 0
    mount()
  }

  function pickLine(i) {
    const st = station.value
    if (!st || i < 0 || i >= st.streams.length || i === line.value) return
    line.value = i
    mount()
  }

  function toggle() {
    const v = audioEl.value
    if (!v || !station.value) return
    ensureAnalyser()
    if (status.value === 'error' || status.value === 'idle') {
      line.value = 0
      netRetryLine = -1
      netRetries = 0
      mount()
      return
    }
    if (status.value === 'playing') v.pause()
    else attemptPlay(token)
  }

  function stop() {
    destroyEngine()
    token += 1
    const v = audioEl.value
    if (v) { v.pause(); v.removeAttribute('src'); v.load() }
    station.value = null
    line.value = 0
    status.value = 'idle'
    message.value = ''
    fatal.value = ''
    reason = ''
  }

  function setVolume(v) {
    const x = Math.max(0, Math.min(1, Number(v) || 0))
    volume.value = x
    muted.value = x === 0
    if (audioEl.value) {
      audioEl.value.volume = x
      audioEl.value.muted = x === 0
    }
    localStorage.setItem(VOL_KEY, String(x))
  }

  function toggleMute() {
    setMuted(!muted.value)
    if (!muted.value && !volume.value) setVolume(0.6)
  }

  function setMuted(m) {
    muted.value = !!m
    if (audioEl.value) audioEl.value.muted = !!m
  }

  function bindAudio(el) {
    audioEl.value = el
    if (!el) return
    el.addEventListener('playing', () => {
      clearStartTimer()
      if (status.value === 'error') return
      status.value = 'playing'
      fatal.value = '' // 重连成功就别再挂着上一次的错误
      if (message.value) message.value = ''
    })
    el.addEventListener('pause', () => { if (status.value === 'playing') status.value = 'paused' })
    el.addEventListener('waiting', () => { if (status.value === 'playing') status.value = 'loading' })
    el.addEventListener('ended', () => {
      if (status.value === 'error' || engineMode === 'hls') return
      advance('源流已断开')
    })
    el.addEventListener('error', () => {
      if (status.value === 'error' || engineMode === 'hls') return // hls.js 的致命错误自有回调处理
      // 换台瞬间旧 MediaSource 的拆卸错误可能晚一步冒出来；新线路是直链时
      // currentSrc 还没换成新地址，这种也一律不算数
      if (Date.now() - mountAt < 800) return
      if (directUrl && el.currentSrc !== directUrl) return
      advance('源无法加载')
    })
    el.volume = volume.value
    el.muted = muted.value
  }

  onBeforeUnmount(() => destroyEngine())

  const playerApi = {
    audioEl, station, status, message, playing, fatal,
    line, lineCount, volume, muted,
    bindAudio, playStation, pickLine, mount, toggle, stop,
    setVolume, setMuted, toggleMute, ensureAnalyser, getSpectrum
  }

  // 供开发期调试与浏览器自动化断言使用
  if (process.env.NODE_ENV === 'development') window.__radioPlayer = playerApi

  return playerApi
}
