<template>
  <div class="stage">
    <div class="top glass">
      <StationLogo :logo="st.logo" :name="st.name" :size="40" eager />
      <div class="meta">
        <b>{{ st.name }}</b>
        <span>
          {{ st.flag }} <i class="cc">{{ st.country }}</i> {{ st.place }}
          · {{ GROUP_LABEL[st.group] }}<template v-if="tags"> · {{ tags }}</template>
          <em v-if="lineCount > 1">线路 {{ line + 1 }}/{{ lineCount }}</em>
        </span>
      </div>

      <span class="stat" :class="status">
        <i class="dot" />{{ STATUS_TEXT[status] || '待收听' }}
      </span>

      <div v-if="lineCount > 1" class="pick">
        <button
          v-for="(s, i) in streams"
          :key="s.url"
          :class="{ on: i === line }"
          :title="s.url"
          @click="player.pickLine(i)"
        >线路 {{ i + 1 }}<b v-if="s.bitrate"> {{ s.bitrate }}k</b></button>
      </div>

      <div class="ops">
        <button class="ic" :title="muted ? '取消静音' : '静音'" @click="player.toggleMute()">
          <svg v-if="!muted" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M11 5 6.5 9H3v6h3.5L11 19V5Z" fill="currentColor" stroke="none" />
            <path d="M15 8.8a4.5 4.5 0 0 1 0 6.4M17.8 6.2a8 8 0 0 1 0 11.6" />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M11 5 6.5 9H3v6h3.5L11 19V5Z" fill="currentColor" stroke="none" />
            <path d="m15.5 9.5 5 5M20.5 9.5l-5 5" />
          </svg>
        </button>
        <button class="ic" :title="isFull ? '退出全屏' : '全屏'" @click="toggleFull">
          <svg v-if="!isFull" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5" />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5" />
          </svg>
        </button>
        <button class="ic" title="收起舞台" @click="closeStage">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
            <path d="M5 5l14 14M19 5L5 19" />
          </svg>
        </button>
      </div>
    </div>

    <div class="body">
      <div
        ref="fullEl"
        class="frame"
        :class="{ 'is-full': isFull }"
        @pointermove="isFull && wakeHud()"
      >
        <div class="visual" @click="player.toggle()">
          <canvas ref="cv" class="cv" />
          <div class="center">
            <StationLogo :logo="st.logo" :name="st.name" :size="84" eager />
            <b class="name">{{ st.name }}</b>
            <span class="sub">{{ st.flag }} {{ st.place || st.country }}<template v-if="tags"> · {{ tags }}</template></span>
            <span class="state" :class="status">{{ statusLine }}</span>
          </div>
        </div>

        <!-- 全屏时顶栏底栏都不在 top layer 里，退出和暂停得留在画面内 -->
        <div
          v-if="isFull"
          class="hud glass"
          :class="{ idle: hudIdle }"
          @pointerenter="holdHud"
          @pointerleave="wakeHud"
        >
          <button class="ic" :title="status === 'playing' ? '暂停' : '播放'" @click="player.toggle()">
            <svg v-if="status === 'playing'" viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
              <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
            </svg>
            <svg v-else viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
              <path d="M8 5l11 7-11 7z" />
            </svg>
          </button>
          <button class="ic" title="退出全屏" @click="toggleFull">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
              <path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5" />
            </svg>
          </button>
        </div>
      </div>
    </div>

    <div class="foot glass">
      <p class="src" :title="currentUrl">{{ currentUrl }}</p>
      <p class="hint">Esc 收起 · 空格暂停 · M 静音 · 点画面切换</p>
      <button class="ic play" :title="status === 'playing' ? '暂停' : '播放'" @click="player.toggle()">
        <svg v-if="status === 'playing'" viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
          <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" />
        </svg>
        <svg v-else viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
          <path d="M8 5l11 7-11 7z" />
        </svg>
      </button>
    </div>
  </div>
</template>

<script>
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import StationLogo from './StationLogo.vue'
import { GROUP_LABEL } from '../lib/constants'

const STATUS_TEXT = { loading: '接入中', playing: '收听中', paused: '已暂停', error: '听不了' }
const BLANK = { name: '', logo: '', country: '', place: '', flag: '', tags: [] }
// 全屏控制浮层的停留时间；鼠标一动就重新计时
const HUD_DWELL = 2600
// 频谱缓冲区按最大 fftSize 备着，getSpectrum 会返回实际填了多少个频点
const SPEC = new Uint8Array(256)

export default {
  name: 'ListenStage',
  components: { StationLogo },
  emits: ['close'],
  setup(props, { emit }) {
    const player = inject('player')
    const cv = ref(null)
    // 全屏要落在 .frame 上：样式里的 .frame:fullscreen 只认真正进 top layer 的那个元素
    const fullEl = ref(null)
    const isFull = ref(false)
    const hudIdle = ref(false)

    const st = computed(() => player.station.value || BLANK)
    const line = computed(() => player.line.value)
    const lineCount = computed(() => player.lineCount.value)
    const status = computed(() => player.status.value)
    const message = computed(() => player.message.value)
    const muted = computed(() => player.muted.value)
    const streams = computed(() => (player.station.value ? player.station.value.streams : []))
    const stream = computed(() => (streams.value[line.value] || null))
    const currentUrl = computed(() => (stream.value ? stream.value.url : ''))
    const tags = computed(() => (st.value.tags || []).slice(0, 3).join(' / '))

    const fmt = s => {
      if (!s) return ''
      const bits = []
      if (s.codec) bits.push(s.codec)
      if (s.bitrate) bits.push(s.bitrate + 'k')
      if (s.hls) bits.push('HLS')
      return bits.join(' ')
    }

    const statusLine = computed(() => {
      if (status.value === 'error') return message.value || '这条流听不了'
      if (status.value === 'loading') return message.value || '正在接入…'
      if (status.value === 'paused') return '已暂停 · 点画面继续'
      if (status.value === 'playing') return '正在收听' + (fmt(stream.value) ? ' · ' + fmt(stream.value) : '')
      return '待收听'
    })

    // ---------- 频谱 ----------
    let raf = 0
    const draw = t => {
      raf = requestAnimationFrame(draw)
      const c = cv.value
      if (!c) return
      const w = c.clientWidth
      const h = c.clientHeight
      if (!w || !h) return
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const pw = Math.round(w * dpr)
      const ph = Math.round(h * dpr)
      if (c.width !== pw || c.height !== ph) {
        c.width = pw
        c.height = ph
      }
      const g = c.getContext('2d')
      g.setTransform(dpr, 0, 0, dpr, 0, 0)
      g.clearRect(0, 0, w, h)
      const cx = w / 2
      const cy = h / 2
      const R = Math.min(w, h) / 2 - 10
      const base = R * 0.52
      const playing = status.value === 'playing'

      // 外圈刻度：像收音机的调谐盘，不抢频谱的戏
      g.strokeStyle = 'rgba(150, 205, 255, 0.1)'
      g.lineWidth = 1
      g.beginPath()
      g.arc(cx, cy, R * 0.94, 0, Math.PI * 2)
      g.stroke()
      g.strokeStyle = 'rgba(255, 205, 140, 0.16)'
      for (let i = 0; i < 60; i++) {
        const a = (i / 60) * Math.PI * 2
        const r0 = R * 0.94
        const r1 = r0 + (i % 5 === 0 ? R * 0.028 : R * 0.014)
        g.beginPath()
        g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0)
        g.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1)
        g.stroke()
      }

      // 真实频谱；拿不到数据就什么都别画，别拿装饰冒充声音
      let bins = 0
      if (playing) bins = player.getSpectrum(SPEC)
      if (bins > 0) {
        const N = 96
        g.lineCap = 'round'
        g.lineWidth = Math.max(2, R * 0.011)
        for (let i = 0; i < N; i++) {
          // 低频密、高频疏：对数取样更像人耳听到的分布
          const idx = Math.min(bins - 1, Math.floor(Math.pow(i / N, 1.35) * bins * 0.62))
          const v = SPEC[idx] / 255
          if (v < 0.02) continue
          const a = -Math.PI / 2 + (i / N) * Math.PI * 2
          const len = (v * v * 0.4 + v * 0.05) * R
          const r0 = base + R * 0.035
          const ca = Math.cos(a)
          const sa = Math.sin(a)
          g.strokeStyle = `rgba(255, 183, 88, ${(0.26 + v * 0.68).toFixed(3)})`
          g.beginPath()
          g.moveTo(cx + ca * r0, cy + sa * r0)
          g.lineTo(cx + ca * (r0 + len), cy + sa * (r0 + len))
          g.stroke()
        }
      }

      // 底盘：一圈呼吸的琥珀线
      const breathe = 0.5 + 0.5 * Math.sin(t / 1400)
      g.strokeStyle = `rgba(255, 183, 88, ${(playing ? 0.42 : 0.16 + breathe * 0.2).toFixed(3)})`
      g.lineWidth = 1
      g.beginPath()
      g.arc(cx, cy, base, 0, Math.PI * 2)
      g.stroke()

      // 缓慢旋转的虚线环，静音时也有活气
      g.save()
      g.translate(cx, cy)
      g.rotate(t / 9000)
      g.setLineDash([2, 11])
      g.strokeStyle = 'rgba(255, 205, 140, 0.22)'
      g.beginPath()
      g.arc(0, 0, base + R * 0.075, 0, Math.PI * 2)
      g.stroke()
      g.restore()

      // 正在收听的红点，在外圈慢慢绕
      if (playing) {
        const a = (t / 2600) % (Math.PI * 2)
        const rx = cx + Math.cos(a) * R * 0.94
        const ry = cy + Math.sin(a) * R * 0.94
        g.fillStyle = 'rgba(255, 77, 94, 0.28)'
        g.beginPath()
        g.arc(rx, ry, 6, 0, Math.PI * 2)
        g.fill()
        g.fillStyle = '#ff4d5e'
        g.beginPath()
        g.arc(rx, ry, 2.6, 0, Math.PI * 2)
        g.fill()
      }
    }

    onMounted(() => { raf = requestAnimationFrame(draw) })
    onBeforeUnmount(() => { cancelAnimationFrame(raf) })

    // ---------- 全屏 ----------
    let hudTimer = 0
    const nativeFull = () => document.fullscreenElement || document.webkitFullscreenElement || null

    function holdHud() {
      hudIdle.value = false
      clearTimeout(hudTimer)
      hudTimer = 0
    }

    function wakeHud() {
      holdHud()
      if (status.value !== 'playing') return
      hudTimer = setTimeout(() => { hudIdle.value = true }, HUD_DWELL)
    }

    const onFullChange = () => {
      isFull.value = nativeFull() === fullEl.value
      if (isFull.value) wakeHud()
      else holdHud()
    }

    watch(status, s => { if (isFull.value && s !== 'playing') holdHud() })

    const exitFull = () => {
      const exit = document.exitFullscreen || document.webkitExitFullscreen
      if (exit) Promise.resolve(exit.call(document)).catch(() => {})
    }

    const toggleFull = () => {
      if (nativeFull()) { exitFull(); return }
      const el = fullEl.value
      if (!el) return
      const request = el.requestFullscreen || el.webkitRequestFullscreen || el.webkitRequestFullScreen
      if (request) {
        Promise.resolve(request.call(el)).catch(() => {})
      }
    }

    const closeStage = () => {
      if (nativeFull()) exitFull()
      emit('close')
    }

    onMounted(() => {
      document.addEventListener('fullscreenchange', onFullChange)
      document.addEventListener('webkitfullscreenchange', onFullChange)
    })
    onBeforeUnmount(() => {
      document.removeEventListener('fullscreenchange', onFullChange)
      document.removeEventListener('webkitfullscreenchange', onFullChange)
      clearTimeout(hudTimer)
      if (nativeFull()) exitFull()
    })

    return {
      player, st, cv, fullEl, line, lineCount, status, muted, streams, currentUrl, tags,
      statusLine, STATUS_TEXT, GROUP_LABEL,
      isFull, hudIdle, toggleFull, wakeHud, holdHud, closeStage
    }
  }
}
</script>

<style scoped>
.stage {
  position: fixed;
  inset: 0;
  z-index: 80;
  display: grid;
  /* 默认列宽会被底栏长 URL 的最小内容宽撑破：列必须钉死在容器内 */
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto 1fr auto;
  gap: 18px;
  padding: 22px clamp(16px, 4vw, 54px);
  background: rgba(6, 7, 10, 0.78);
  backdrop-filter: blur(30px) saturate(1.2);
  -webkit-backdrop-filter: blur(30px) saturate(1.2);
}

.top,
.foot {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 18px;
  border-radius: var(--radius-lg);
}

.top {
  flex-wrap: wrap;
}

.meta {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.meta b {
  font-size: 16px;
}

.meta span {
  font-size: 11.5px;
  color: var(--text-mid);
  letter-spacing: 0.3px;
}

.meta em {
  font-style: normal;
  margin-left: 6px;
  color: var(--accent);
}

.cc {
  font-style: normal;
  font-size: 9.5px;
  letter-spacing: 0.6px;
  padding: 1px 4px;
  margin-right: 3px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.1);
  color: var(--text-low);
}

.stat {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 11px;
  border-radius: 999px;
  font-size: 11.5px;
  background: rgba(255, 255, 255, 0.07);
  color: var(--text-mid);
  white-space: nowrap;
}

.stat .dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}

.stat.playing {
  color: var(--accent);
}

.stat.playing .dot {
  animation: pulse 1.6s var(--ease) infinite;
}

.stat.loading {
  color: #ffd79a;
}

.stat.error {
  color: #ff9a9a;
}

@keyframes pulse {
  50% { opacity: 0.35; transform: scale(0.75); }
}

.pick {
  display: flex;
  gap: 4px;
  padding: 3px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  overflow: auto;
  scrollbar-width: none;
}

.pick button {
  padding: 6px 11px;
  border-radius: 999px;
  font-size: 11.5px;
  color: var(--text-mid);
  white-space: nowrap;
}

.pick button.on {
  background: var(--accent);
  color: #241103;
  font-weight: 600;
}

.pick button b {
  font-weight: 500;
  opacity: 0.7;
}

.ops {
  display: flex;
  gap: 6px;
  margin-left: auto;
}

.ic {
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.07);
  color: var(--text-hi);
  transition: 0.2s var(--ease);
}

.ic:hover {
  background: rgba(255, 255, 255, 0.15);
}

.body {
  display: grid;
  place-items: center;
  min-height: 0;
}

.frame {
  width: min(72vh, 720px, 92vw);
  aspect-ratio: 1;
  max-height: 100%;
  border-radius: 50%;
  overflow: hidden;
  background:
    radial-gradient(circle at 50% 42%, rgba(255, 183, 88, 0.07), rgba(6, 7, 10, 0) 46%),
    radial-gradient(circle at 50% 50%, #101018 0%, #07080b 72%);
  box-shadow: 0 60px 130px -50px #000, 0 0 0 1px rgba(255, 255, 255, 0.07);
}

/* is-full 是按 fullscreenchange 打的标，给不认 :fullscreen 前缀的老 Safari 兜个底 */
.frame:fullscreen,
.frame.is-full {
  width: 100vw;
  height: 100vh;
  max-height: none;
  border-radius: 0;
  aspect-ratio: auto;
  background:
    radial-gradient(circle at 50% 45%, rgba(255, 183, 88, 0.06), rgba(6, 7, 10, 0) 42%),
    #07080b;
}

.visual {
  position: relative;
  width: 100%;
  height: 100%;
  cursor: pointer;
}

.cv {
  display: block;
  width: 100%;
  height: 100%;
}

.center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 11px;
  padding: 0 22%;
  text-align: center;
  pointer-events: none;
}

.name {
  font-size: 20px;
  letter-spacing: 0.3px;
  line-height: 1.3;
}

.sub {
  font-size: 12px;
  color: var(--text-low);
  line-height: 1.5;
}

.state {
  font-size: 12px;
  color: var(--text-mid);
  line-height: 1.6;
}

.state.playing {
  color: var(--accent);
}

.state.error {
  color: #ff9a9a;
}

.state.loading {
  color: #ffd79a;
}

/* 全屏画面内的唯一出口：贴右下角，静置两秒多就淡下去，鼠标一动又回来 */
.hud {
  position: absolute;
  right: 22px;
  bottom: 24px;
  display: flex;
  gap: 6px;
  padding: 5px;
  border-radius: 999px;
  transition: opacity 0.32s var(--ease), transform 0.32s var(--ease);
}

.hud.idle {
  opacity: 0;
  transform: translateY(10px);
  pointer-events: none;
}

.foot {
  justify-content: space-between;
}

.src {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-family: ui-monospace, Consolas, monospace;
  font-size: 10.5px;
  color: var(--text-low);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hint {
  font-size: 11px;
  color: var(--text-low);
  white-space: nowrap;
}

.play {
  flex: none;
}

@media (max-width: 860px) {
  .hint { display: none; }
}

/* 手机：边距收紧、频谱铺满；线路选择占整行横向滚动 */
@media (max-width: 640px) {
  .stage {
    gap: 10px;
    padding: calc(10px + env(safe-area-inset-top)) 10px calc(10px + env(safe-area-inset-bottom));
  }

  .top,
  .foot {
    gap: 10px;
    padding: 10px 12px;
    border-radius: 16px;
  }

  .meta {
    flex: 1 1 90px;
    min-width: 0;
  }

  .meta b,
  .meta span {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .meta b {
    font-size: 14px;
  }

  .stat {
    order: 1;
  }

  .ops {
    order: 2;
    margin-left: 0;
  }

  .pick {
    order: 3;
    flex: 1 1 100%;
    min-width: 0;
  }

  .frame {
    width: min(92vw, 62vh);
    border-radius: 50%;
  }

  .name {
    font-size: 17px;
  }

  .hud {
    right: 12px;
    bottom: calc(12px + env(safe-area-inset-bottom));
  }

  .foot {
    padding: 8px 12px;
  }
}
</style>
