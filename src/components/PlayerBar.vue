<template>
  <transition name="rise">
    <div v-if="station" class="player glass">
      <span class="art" title="打开沉浸收听" @click="$emit('expand')">
        <StationLogo :logo="station.logo" :name="station.name" :size="46" eager />
        <i class="live" :class="status" :title="STATUS_TEXT[status] || ''" />
      </span>

      <div class="meta" title="打开沉浸收听" @click="$emit('expand')">
        <div class="name">{{ station.name }}</div>
        <div class="sub" :class="{ warn: status === 'error', dim: status === 'loading' }">
          <template v-if="status === 'error' || status === 'loading'">
            <span>{{ message || (status === 'error' ? '播放失败' : '正在接入…') }}</span>
          </template>
          <template v-else>
            <span>{{ station.flag }} <i class="cc">{{ station.country }}</i> {{ station.place }} · {{ GROUP_LABEL[station.group] }}</span>
            <span v-if="stream" class="q">{{ fmt(stream) }}</span>
          </template>
        </div>
      </div>

      <div class="ctrls">
        <button title="上一个" @click="$emit('prev')">⟨</button>
        <button class="main" :title="playing ? '暂停' : '播放'" @click="$emit('toggle')">
          {{ playing ? '❚❚' : '▶' }}
        </button>
        <button title="下一个" @click="$emit('next')">⟩</button>
      </div>

      <div class="vol">
        <button class="mute" :title="muted ? '取消静音' : '静音'" @click="$emit('toggle-mute')">
          <svg v-if="!muted" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M11 5 6.5 9H3v6h3.5L11 19V5Z" fill="currentColor" stroke="none" />
            <path d="M15 8.8a4.5 4.5 0 0 1 0 6.4M17.8 6.2a8 8 0 0 1 0 11.6" />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M11 5 6.5 9H3v6h3.5L11 19V5Z" fill="currentColor" stroke="none" />
            <path d="m15.5 9.5 5 5M20.5 9.5l-5 5" />
          </svg>
        </button>
        <input
          type="range"
          min="0"
          max="1"
          step="0.01"
          :value="volume"
          aria-label="音量"
          @input="$emit('update:volume', +$event.target.value)"
        >
      </div>

      <button class="expand" @click="$emit('expand')">沉浸收听 ↗</button>
      <button class="close" title="关闭" @click="$emit('close')">×</button>
    </div>
  </transition>
</template>

<script>
import { computed } from 'vue'
import StationLogo from './StationLogo.vue'
import { GROUP_LABEL } from '../lib/constants'

export default {
  name: 'PlayerBar',
  components: { StationLogo },
  props: {
    station: { type: Object, default: null },
    playing: { type: Boolean, default: false },
    status: { type: String, default: 'idle' },
    message: { type: String, default: '' },
    line: { type: Number, default: 0 },
    volume: { type: Number, default: 0.8 },
    muted: { type: Boolean, default: false }
  },
  emits: ['toggle', 'toggle-mute', 'prev', 'next', 'expand', 'close', 'update:volume'],
  setup(props) {
    const STATUS_TEXT = { loading: '接入中', playing: '收听中', paused: '已暂停', error: '听不了' }
    const stream = computed(() => (props.station ? props.station.streams[props.line] : null))
    const fmt = s => {
      const bits = []
      if (s.codec) bits.push(s.codec)
      if (s.bitrate) bits.push(s.bitrate + 'k')
      if (s.hls) bits.push('HLS')
      return bits.join(' ')
    }
    return { stream, fmt, STATUS_TEXT, GROUP_LABEL }
  }
}
</script>

<style scoped>
.player {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 16px;
  border-radius: 999px;
  z-index: 22;
  max-width: calc(100vw - 32px);
}

.art {
  position: relative;
  display: grid;
  place-items: center;
  cursor: pointer;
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

.live {
  position: absolute;
  right: -2px;
  top: -2px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--text-low);
}

.live.playing {
  background: var(--accent);
  box-shadow: 0 0 0 4px var(--pin-glow);
  animation: beat 1.5s infinite;
}

.live.loading {
  background: #ffd79a;
  box-shadow: 0 0 0 4px rgba(255, 215, 154, 0.16);
}

.live.error {
  background: #ff7b7b;
  box-shadow: 0 0 0 4px rgba(255, 123, 123, 0.18);
}

.live.paused {
  background: #9aa6bd;
}

@keyframes beat {
  50% { box-shadow: 0 0 0 8px rgba(255, 183, 88, 0); }
}

.meta {
  min-width: 128px;
  max-width: 260px;
  cursor: pointer;
}

.name {
  font-size: 14px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sub {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
  color: var(--text-low);
  margin-top: 3px;
}

.sub.warn,
.sub.dim {
  display: block;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.sub.warn {
  color: #ff9a9a;
}

.q {
  padding: 1px 6px;
  border-radius: 6px;
  background: rgba(90, 208, 255, 0.16);
  color: #9fd8ff;
  font-size: 10px;
  white-space: nowrap;
}

.ctrls {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ctrls button {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  color: var(--text-mid);
  font-size: 15px;
  transition: 0.2s var(--ease);
}

.ctrls button:hover {
  background: rgba(255, 255, 255, 0.09);
  color: var(--text-hi);
}

.ctrls .main {
  width: 44px;
  height: 44px;
  background: var(--accent);
  color: #241103;
  font-size: 14px;
  box-shadow: 0 0 26px rgba(255, 183, 88, 0.35);
}

.ctrls .main:hover {
  background: #ffc977;
  color: #241103;
}

.vol {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mute {
  display: grid;
  place-items: center;
  color: var(--text-mid);
  opacity: 0.8;
}

.mute:hover {
  opacity: 1;
  color: var(--accent);
}

.vol input {
  width: 84px;
  accent-color: var(--accent);
}

.expand {
  font-size: 12px;
  color: var(--text-mid);
  padding: 8px 12px;
  border-radius: 999px;
  border: 1px solid var(--line);
  white-space: nowrap;
}

.expand:hover {
  border-color: rgba(255, 183, 88, 0.45);
  color: var(--accent);
}

.close {
  color: var(--text-low);
  font-size: 19px;
}

.rise-enter-active,
.rise-leave-active {
  transition: 0.4s var(--ease);
}

.rise-enter-from,
.rise-leave-to {
  opacity: 0;
  transform: translate(-50%, 26px);
}

@media (max-width: 900px) {
  .vol, .expand { display: none; }
}

/* 手机：整条铺在底部安全区上方，信息区吃满剩余宽度 */
@media (max-width: 640px) {
  .player {
    left: 8px;
    right: 8px;
    bottom: calc(10px + env(safe-area-inset-bottom));
    transform: none;
    max-width: none;
    gap: 9px;
    padding: 9px 12px;
    border-radius: 18px;
  }

  .rise-enter-from,
  .rise-leave-to {
    transform: translateY(24px);
  }

  .meta {
    flex: 1;
    min-width: 0;
    max-width: none;
  }

  /* 自动播放被浏览器拒掉时会转静音续播，移动端得留一个能开声音的开关 */
  .vol {
    display: flex;
  }

  .mute {
    padding: 6px;
  }

  .vol input {
    display: none;
  }

  .ctrls button {
    width: 32px;
    height: 32px;
  }

  .ctrls .main {
    width: 42px;
    height: 42px;
  }

  .expand {
    display: none;
  }

  .close {
    padding: 6px 2px;
  }
}

/* 特别窄的屏：收起上一台/下一台，把宽度让给电台名 */
@media (max-width: 420px) {
  .ctrls button:not(.main) {
    display: none;
  }
}
</style>
