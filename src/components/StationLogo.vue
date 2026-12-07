<template>
  <span ref="root" class="logo" :style="box">
    <b>{{ text }}</b>
    <img
      v-if="wanted && logo && !broken"
      :src="logo"
      :class="{ ready: loaded }"
      :alt="name"
      loading="lazy"
      decoding="async"
      @load="onLoad"
      @error="onError"
    >
  </span>
</template>

<script>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

// 台标多半挂在别人的服务器上，死链、慢链一大堆。浏览器给 <img> 的优先级是
// LOWEST，和 <audio> 的直播流请求同一个延迟队列；面板一次铺 60 行，光是
// 懒加载的余量就能一次点着几十个台标请求。队列塞满时 Chrome 的调度器会把
// 媒体请求一起压住——点了电台却半天不出声就是这么来的。所以这里自己管：
// 只有滚进视口的才排队，全页并发最多 4 个，挂死的 9 秒判负让出名额。
const MAX_INFLIGHT = 4
const LOAD_TIMEOUT = 9000
const queue = []
let inflight = 0

function pump() {
  while (inflight < MAX_INFLIGHT && queue.length) {
    const job = queue.shift()
    if (job.cancelled) continue
    job.started = true
    inflight += 1
    job.start()
  }
}

// 返回幂等的释放函数：成功、失败、超时、组件销毁都靠它腾出名额
function takeSlot(start) {
  const job = { start, cancelled: false, done: false, started: false }
  queue.push(job)
  pump()
  return () => {
    if (job.done) return
    job.done = true
    if (!job.started) { job.cancelled = true; return }
    inflight -= 1
    pump()
  }
}

const observed = new WeakMap()
let io = null
function observe(el, fire) {
  if (typeof IntersectionObserver === 'undefined') { fire(); return }
  if (!io) {
    io = new IntersectionObserver(entries => {
      for (const en of entries) {
        if (!en.isIntersecting) continue
        const f = observed.get(en.target)
        if (f) { observed.delete(en.target); io.unobserve(en.target); f() }
      }
    }, { rootMargin: '96px 0px' })
  }
  observed.set(el, fire)
  io.observe(el)
}
function unobserve(el) {
  if (io && observed.has(el)) { observed.delete(el); io.unobserve(el) }
}

export default {
  name: 'StationLogo',
  props: {
    logo: { type: String, default: '' },
    name: { type: String, default: '' },
    size: { type: Number, default: 38 },
    // 播放条和舞台上的台标必须立刻出现，不参与排队
    eager: { type: Boolean, default: false }
  },
  setup(props) {
    const root = ref(null)
    const broken = ref(false)
    const loaded = ref(false)
    // wanted 表示这张图已经「轮到加载」：视口内 + 拿到并发名额
    const wanted = ref(false)
    let release = null
    let timer = 0
    let near = false

    const clearTimer = () => { if (timer) { clearTimeout(timer); timer = 0 } }

    const done = () => {
      clearTimer()
      if (release) { release(); release = null }
    }

    const onLoad = () => { loaded.value = true; done() }
    const onError = () => { broken.value = true; done() }

    const begin = () => {
      if (wanted.value || broken.value || !props.logo) return
      release = takeSlot(() => {
        wanted.value = true
        timer = setTimeout(() => {
          // 图挂死了就撤下元素，浏览器会中止这趟请求，名额留给后面的
          if (!loaded.value) { broken.value = true; wanted.value = false }
          done()
        }, LOAD_TIMEOUT)
      })
    }

    if (props.eager) {
      wanted.value = true
    } else {
      onMounted(() => {
        if (!root.value) return
        observe(root.value, () => { near = true; begin() })
      })
    }

    watch(() => props.logo, () => {
      broken.value = false
      loaded.value = false
      done()
      if (props.eager) { wanted.value = true; return }
      if (near) { wanted.value = false; begin() }
    })

    onBeforeUnmount(() => {
      clearTimer()
      if (release) { release(); release = null }
      if (root.value) unobserve(root.value)
    })

    const box = computed(() => ({
      width: props.size + 'px',
      height: props.size + 'px',
      borderRadius: Math.round(props.size * 0.3) + 'px',
      fontSize: Math.round(props.size * 0.3) + 'px'
    }))
    const text = computed(() => {
      const n = (props.name || '?').replace(/[（(].*$/, '').trim()
      return /[一-龥]/.test(n) ? n.slice(0, 2) : n.slice(0, 3).toUpperCase()
    })
    return { root, broken, loaded, wanted, box, text, onLoad, onError }
  }
}
</script>

<style scoped>
.logo {
  position: relative;
  flex: none;
  display: grid;
  place-items: center;
  background: rgba(255, 255, 255, 0.07);
  overflow: hidden;
}

.logo b {
  font-weight: 600;
  color: var(--text-mid);
  letter-spacing: 0.5px;
}

.logo img {
  position: absolute;
  inset: 1px;
  width: calc(100% - 2px);
  height: calc(100% - 2px);
  object-fit: contain;
  opacity: 0;
  transition: opacity 0.3s var(--ease);
}

.logo img.ready {
  opacity: 1;
}
</style>
