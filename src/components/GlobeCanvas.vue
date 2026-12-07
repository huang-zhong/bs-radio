<template>
  <canvas
    ref="canvasEl"
    class="globe"
    :class="{ 'is-grabbing': dragging }"
    @pointerdown="onDown"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
    @pointerleave="onLeave"
    @wheel.prevent="onWheel"
  />
</template>

<script>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { clampLat, easeInOut, pointInRing, projectRing, ringArea, shortestDelta, tracePath, unproject } from '../lib/globe'

// 光点三档：1 国家级大台，2 省市台 / 垂类台，3 小台与网络台。倍数收着给，大的别压过别人
const TIER_SIZE = { 1: 1.15, 2: 0.85, 3: 0.6 }
const DEG = Math.PI / 180
// 光晕的脉动分成 4 档：同一个可见半球里，同档的点子能并成一条路径一次填完
const HALO_N = 4
const HALO_FILL = []
const HALO_K = []
for (let b = 0; b < HALO_N; b++) {
  const p = (b + 0.5) / HALO_N
  HALO_FILL.push(`rgba(255, 183, 88, ${(0.03 + p * 0.08).toFixed(3)})`)
  HALO_K.push(1.9 + p * 0.7)
}

export default {
  name: 'GlobeCanvas',
  props: {
    countries: { type: Array, default: () => [] },
    pins: { type: Array, default: () => [] },
    activeId: { type: String, default: '' },
    activeCountry: { type: String, default: '' },
    focus: { type: Object, default: null }
  },
  emits: ['pin-click', 'pin-hover', 'country-click', 'blank-click'],
  setup(props, { emit }) {
    const canvasEl = ref(null)
    const dragging = ref(false)
    let g2d = null
    let raf = 0
    let w = 0
    let h = 0
    let lon = 104
    let lat = 24
    let zoom = 1
    let vx = 0.12
    let vy = 0
    let pointer = null
    let moved = 0
    // 多指手势：双指捏合缩放
    const pointers = new Map()
    let pinchDist = 0
    // 命中框和光点向量都复用，一万多个点每帧重新分配对象会把时间全喂给 GC
    const hitPool = []
    let hitN = 0
    const haloBufs = Array.from({ length: HALO_N }, () => [])
    const coreBuf = []
    const dimBuf = [] // 没有实测可听线路的台：淡一档画成空心圈，先画，让实点压在上面
    let pv = new Float64Array(0)
    let pph = new Float64Array(0)
    let psz = new Float64Array(0)
    let pglow = new Uint8Array(0)
    let pun = new Uint8Array(0)
    let pid = []
    let psrc = []
    let pn = 0
    // 低倍率下的光点聚合：同城的几十个台投到屏幕上只差一两个像素，逐个画就是一坨
    const aggMap = new Map()
    const aggX = []
    const aggY = []
    const aggS = []
    const aggN2 = []
    const aggG = []
    const aggPh = []
    let aggLen = 0
    let flight = null
    let hoveredId = ''
    let dpr = 1
    // 大气光晕和球体底色只跟尺寸/缩放有关，自转时不变，画一次存起来反复贴
    let bgCanvas = null
    let bgKey = ''

    // 每帧读一万次响应式对象，时间全喂给 Proxy：台名、档位、向量在 props 变化时摊平成普通数组
    const setPins = list => {
      const n = list.length
      pn = n
      pv = new Float64Array(n * 3)
      pph = new Float64Array(n)
      psz = new Float64Array(n)
      pglow = new Uint8Array(n)
      pun = new Uint8Array(n)
      pid = new Array(n)
      psrc = new Array(n)
      for (let i = 0; i < n; i++) {
        const p = list[i]
        const la = p.lat * DEG
        const lo = p.lng * DEG
        const cl = Math.cos(la)
        pv[i * 3] = cl * Math.sin(lo)
        pv[i * 3 + 1] = cl * Math.cos(lo)
        pv[i * 3 + 2] = Math.sin(la)
        pph[i] = p.lng + p.lat
        psz[i] = TIER_SIZE[p.tier] || TIER_SIZE[2]
        pun[i] = p.proven ? 0 : 1
        pglow[i] = (p.tier || 2) < 3 && p.proven ? 1 : 0
        pid[i] = p.id
        psrc[i] = p
      }
    }
    watch(() => props.pins, setPins, { immediate: true })

    const resize = () => {
      const c = canvasEl.value
      if (!c) return
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      w = c.clientWidth
      h = c.clientHeight
      c.width = Math.round(w * dpr)
      c.height = Math.round(h * dpr)
      g2d.setTransform(dpr, 0, 0, dpr, 0, 0)
      bgKey = ''
    }

    const radius = () => Math.min(w, h) * 0.42 * zoom

    // 点击命中用的国家表：先算好外接框和面积，小国排在前面，被大国包住时也能先命中自己
    const regions = computed(() => {
      const out = []
      for (const c of props.countries) {
        if (!c.rings || !c.rings.length) continue
        let a = 0
        let wrap = false
        let box = null
        for (const ring of c.rings) {
          a += ringArea(ring)
          for (const [lo, la] of ring) {
            if (!box) box = [lo, la, lo, la]
            else {
              if (lo < box[0]) box[0] = lo
              if (la < box[1]) box[1] = la
              if (lo > box[2]) box[2] = lo
              if (la > box[3]) box[3] = la
            }
          }
          if (ring.some((p, i) => i && Math.abs(p[0] - ring[i - 1][0]) > 180)) wrap = true
        }
        if (!a) continue
        out.push({ name: c.name, iso: c.iso, rings: c.rings, box, wrap, a, centroid: c.centroid })
      }
      return out.sort((x, y) => x.a - y.a)
    })

    const countryAt = (x, y) => {
      const r = radius()
      const g = unproject(x - w / 2, y - h / 2, lon, lat, r)
      if (!g) return null
      for (const c of regions.value) {
        if (!c.wrap && (g.lon < c.box[0] || g.lon > c.box[2])) continue
        if (g.lat < c.box[1] || g.lat > c.box[3]) continue
        for (const ring of c.rings) {
          if (pointInRing(ring, g.lon, g.lat)) {
            return { name: c.name, iso: c.iso, lat: c.centroid ? c.centroid[1] : 0, lng: c.centroid ? c.centroid[0] : 0 }
          }
        }
      }
      return null
    }

    // 画之前先按外接框算好球心距与像素跨度：背面整块跳过，缩不到一个像素的小岛不画
    const shapes = computed(() => props.countries.map(c => {
      let lo0 = Infinity, lo1 = -Infinity, la0 = Infinity, la1 = -Infinity
      const rings = []
      for (const ring of c.rings || []) {
        if (ring.length < 3) continue
        let a = Infinity, b = -Infinity, p = Infinity, q = -Infinity
        for (const [lo, la] of ring) {
          if (lo < a) a = lo
          if (lo > b) b = lo
          if (la < p) p = la
          if (la > q) q = la
        }
        rings.push({ pts: ring, a, b, p, q, span: Math.max(b - a, q - p) })
        if (a < lo0) lo0 = a
        if (b > lo1) lo1 = b
        if (p < la0) la0 = p
        if (q > la1) la1 = q
      }
      const clon = (lo0 + lo1) / 2
      const clat = (la0 + la1) / 2
      const ang = Math.hypot((lo1 - lo0) * 0.5 * Math.cos(clat * DEG), (la1 - la0) * 0.5) * DEG
      return { iso: c.iso, rings, vec: [Math.cos(clat * DEG) * Math.sin(clon * DEG), Math.cos(clat * DEG) * Math.cos(clon * DEG), Math.sin(clat * DEG)], margin: Math.sin(ang) }
    }))

    // 选中的国家不做几何形变，改成「从里往外打亮」：轮廓内铺一层跟着区域走的柔光
    let glow = 0

    const regionOf = k => {
      if (!k) return null
      for (const c of regions.value) if (c.iso === k || c.name === k) return c
      return null
    }

    const drawRegion = (c, t, r, cx, cy) => {
      if (!c || glow < 0.01) return
      const subs = []
      for (const ring of c.rings) subs.push(...projectRing(ring, lon, lat, r, cx, cy))
      if (!subs.length) return
      let x0 = Infinity
      let y0 = Infinity
      let x1 = -Infinity
      let y1 = -Infinity
      for (const flat of subs) {
        for (let i = 0; i < flat.length; i += 2) {
          if (flat[i] < x0) x0 = flat[i]
          if (flat[i] > x1) x1 = flat[i]
          if (flat[i + 1] < y0) y0 = flat[i + 1]
          if (flat[i + 1] > y1) y1 = flat[i + 1]
        }
      }
      const a = glow * (0.86 + 0.14 * Math.sin(t / 780))
      const gx = (x0 + x1) / 2
      const gy = (y0 + y1) / 2
      const rad = Math.max(14, Math.hypot(x1 - x0, y1 - y0) / 2)
      tracePath(g2d, subs, true)
      const lit = g2d.createRadialGradient(gx, gy, rad * 0.08, gx, gy, rad)
      lit.addColorStop(0, `rgba(255, 196, 110, ${(0.3 * a).toFixed(3)})`)
      lit.addColorStop(0.65, `rgba(255, 170, 80, ${(0.13 * a).toFixed(3)})`)
      lit.addColorStop(1, `rgba(255, 120, 60, ${(0.04 * a).toFixed(3)})`)
      g2d.fillStyle = lit
      g2d.fill()
      g2d.save()
      g2d.shadowColor = `rgba(255, 183, 88, ${(0.55 * a).toFixed(3)})`
      g2d.shadowBlur = 16 * a
      g2d.strokeStyle = `rgba(255, 226, 180, ${(0.34 + 0.46 * a).toFixed(3)})`
      g2d.lineWidth = 1.5
      g2d.stroke()
      g2d.restore()
    }

    const draw = t => {
      const cx = w / 2
      const cy = h / 2
      const r = radius()
      const key = `${w}x${h}x${r.toFixed(1)}x${dpr}`
      if (!bgCanvas || bgKey !== key) {
        bgCanvas = document.createElement('canvas')
        bgCanvas.width = Math.round(w * dpr)
        bgCanvas.height = Math.round(h * dpr)
        const b = bgCanvas.getContext('2d')
        b.setTransform(dpr, 0, 0, dpr, 0, 0)
        const halo = b.createRadialGradient(cx, cy, r * 0.9, cx, cy, r * 1.32)
        halo.addColorStop(0, 'rgba(255, 183, 88, 0.14)')
        halo.addColorStop(1, 'rgba(255, 183, 88, 0)')
        b.fillStyle = halo
        b.beginPath()
        b.arc(cx, cy, r * 1.32, 0, Math.PI * 2)
        b.fill()
        const sea = b.createRadialGradient(cx - r * 0.35, cy - r * 0.45, r * 0.1, cx, cy, r)
        sea.addColorStop(0, '#1b3552')
        sea.addColorStop(0.55, '#0d1c30')
        sea.addColorStop(1, '#05080f')
        b.fillStyle = sea
        b.beginPath()
        b.arc(cx, cy, r, 0, Math.PI * 2)
        b.fill()
        bgKey = key
      }
      g2d.clearRect(0, 0, w, h)
      g2d.drawImage(bgCanvas, 0, 0, w, h)

      g2d.save()
      g2d.beginPath()
      g2d.arc(cx, cy, r, 0, Math.PI * 2)
      g2d.clip()

      g2d.strokeStyle = 'rgba(150, 205, 255, 0.09)'
      g2d.lineWidth = 1
      for (let g = -60; g <= 60; g += 30) {
        const pts = []
        for (let l = -180; l <= 180; l += 3) pts.push([l, g])
        tracePath(g2d, projectRing(pts, lon, lat, r, cx, cy))
        g2d.stroke()
      }
      for (let l = -180; l < 180; l += 30) {
        const pts = []
        for (let g = -85; g <= 85; g += 3) pts.push([l, g])
        tracePath(g2d, projectRing(pts, lon, lat, r, cx, cy))
        g2d.stroke()
      }

      g2d.fillStyle = 'rgba(255, 195, 120, 0.055)'
      g2d.strokeStyle = 'rgba(255, 205, 140, 0.4)'
      g2d.lineWidth = 0.9
      // 所有可见陆地并成一条路径，填一次描一次：一千多次 draw call 降到两次
      const subs = []
      const cpx = Math.cos(lat * DEG) * Math.sin(lon * DEG)
      const cpy = Math.cos(lat * DEG) * Math.cos(lon * DEG)
      const cpz = Math.sin(lat * DEG)
      for (const c of shapes.value) {
        const v = c.vec
        if (cpx * v[0] + cpy * v[1] + cpz * v[2] < -c.margin - 0.02) continue
        for (const rg of c.rings) {
          if (rg.span * DEG * r < 1.1) continue
          const n = projectRing(rg.pts, lon, lat, r, cx, cy)
          for (const s2 of n) subs.push(s2)
        }
      }
      tracePath(g2d, subs, true)
      g2d.fill()
      g2d.stroke()
      glow += ((props.activeCountry ? 1 : 0) - glow) * 0.18
      drawRegion(regionOf(props.activeCountry), t, r, cx, cy)
      g2d.restore()

      g2d.strokeStyle = 'rgba(255, 225, 180, 0.2)'
      g2d.lineWidth = 1.2
      g2d.beginPath()
      g2d.arc(cx, cy, r, 0, Math.PI * 2)
      g2d.stroke()

      hitN = 0
      const pinR = Math.max(1.5, Math.min(2.6, r * 0.0068))
      let star = null
      for (const b of haloBufs) b.length = 0
      coreBuf.length = 0
      dimBuf.length = 0
      // 网格按 zoom 收放：拉远时欧洲几百个台在屏幕上只占一小片，10px 一格里并成一颗
      const aggCell = zoom < 1.25 ? 10 : zoom < 1.8 ? 7 : zoom < 2.4 ? 5 : 0
      aggMap.clear()
      aggLen = 0
      // 相机系的旋转矩阵代替逐点三角函数：一万个点一帧能省掉几万次 sin/cos
      const cl = Math.cos(lon * DEG)
      const sl = Math.sin(lon * DEG)
      const cb = Math.cos(lat * DEG)
      const sb = Math.sin(lat * DEG)
      const act = props.activeId
      for (let i = 0; i < pn; i++) {
        const j = i * 3
        const px = pv[j]
        const py = pv[j + 1]
        const pz = pv[j + 2]
        const h = cl * py + sl * px
        const Z = sb * pz + cb * h
        if (Z <= 0.001) continue
        const x = cx + r * (cl * px - sl * py)
        const y = cy - r * (cb * pz - sb * h)
        const s = pinR * psz[i]
        let hh = hitPool[hitN]
        if (!hh) hh = hitPool[hitN] = { x: 0, y: 0, r: 0, station: null }
        hh.x = x
        hh.y = y
        hh.r = Math.max(10, s * 4.5)
        hh.station = psrc[i]
        hitN++
        if (pid[i] === act) {
          star = { x, y, s }
          continue
        }
        // 可听台先只登记进网格，等这一帧收尾再按桶画；空心台不并，它们本来就淡
        if (aggCell && !pun[i]) {
          const gx = (x / aggCell) | 0
          const gy = (y / aggCell) | 0
          const k = gx * 8192 + gy
          let bi = aggMap.get(k)
          if (bi === undefined) {
            bi = aggLen++
            aggMap.set(k, bi)
            aggX[bi] = x
            aggY[bi] = y
            aggS[bi] = s
            aggN2[bi] = 1
            aggG[bi] = pglow[i]
            aggPh[bi] = pph[i]
          } else {
            aggN2[bi]++
            aggX[bi] += x
            aggY[bi] += y
            if (s > aggS[bi]) aggS[bi] = s
            aggG[bi] |= pglow[i]
          }
          continue
        }
        // 一条实测可听线路都没有的台：画成空心圈，留得住又不会误读成「台坏了」
        if (pun[i]) {
          dimBuf.push(x, y, Math.max(2.6, s * 1.15))
          continue
        }
        if (pglow[i]) {
          const pulse = 0.5 + 0.5 * Math.sin(t / 620 + pph[i])
          const bk = pulse >= 0.999 ? HALO_N - 1 : (pulse * HALO_N) | 0
          haloBufs[bk].push(x, y, s)
        }
        coreBuf.push(x, y, s)
      }
      // 一格里的台并成一颗：位置取重心，半径随台数开方长
      for (let bi = 0; bi < aggLen; bi++) {
        const n2 = aggN2[bi]
        const x = aggX[bi] / n2
        const y = aggY[bi] / n2
        const s = n2 > 1 ? aggS[bi] * Math.min(1.9, 0.95 + 0.18 * Math.sqrt(n2)) : aggS[bi]
        if (aggG[bi]) {
          const pulse = 0.5 + 0.5 * Math.sin(t / 620 + aggPh[bi])
          const bk = pulse >= 0.999 ? HALO_N - 1 : (pulse * HALO_N) | 0
          haloBufs[bk].push(x, y, s)
        }
        coreBuf.push(x, y, s)
      }
      if (dimBuf.length) {
        g2d.strokeStyle = 'rgba(255, 183, 88, 0.75)'
        g2d.lineWidth = 1.1
        g2d.beginPath()
        for (let i = 0; i < dimBuf.length; i += 3) {
          g2d.moveTo(dimBuf[i] + dimBuf[i + 2], dimBuf[i + 1])
          g2d.arc(dimBuf[i], dimBuf[i + 1], dimBuf[i + 2], 0, Math.PI * 2)
        }
        g2d.stroke()
      }
      for (let b = 0; b < HALO_N; b++) {
        const buf = haloBufs[b]
        if (!buf.length) continue
        const k = HALO_K[b]
        g2d.fillStyle = HALO_FILL[b]
        g2d.beginPath()
        for (let i = 0; i < buf.length; i += 3) {
          const rr = buf[i + 2] * k
          g2d.moveTo(buf[i] + rr, buf[i + 1])
          g2d.arc(buf[i], buf[i + 1], rr, 0, Math.PI * 2)
        }
        g2d.fill()
      }
      g2d.fillStyle = 'rgba(255, 196, 118, 0.92)'
      g2d.beginPath()
      for (let i = 0; i < coreBuf.length; i += 3) {
        g2d.moveTo(coreBuf[i] + coreBuf[i + 2], coreBuf[i + 1])
        g2d.arc(coreBuf[i], coreBuf[i + 1], coreBuf[i + 2], 0, Math.PI * 2)
      }
      g2d.fill()

      if (star) {
        // 正在收听的那一颗：两圈声波往外扩，满地球琥珀点里一眼就能找回来
        g2d.fillStyle = 'rgba(255, 77, 94, 0.16)'
        g2d.beginPath()
        g2d.arc(star.x, star.y, star.s * 3.2, 0, Math.PI * 2)
        g2d.fill()
        for (const [phase, alpha] of [[0, 0.62], [0.5, 0.38]]) {
          const k = ((t / 1800 + phase) % 1)
          g2d.strokeStyle = `rgba(255, 77, 94, ${(alpha * (1 - k)).toFixed(3)})`
          g2d.lineWidth = 1.4
          g2d.beginPath()
          g2d.arc(star.x, star.y, star.s * (1.5 + k * 5.5), 0, Math.PI * 2)
          g2d.stroke()
        }
        g2d.save()
        g2d.shadowColor = 'rgba(255, 77, 94, 0.95)'
        g2d.shadowBlur = 10
        g2d.fillStyle = '#ff4d5e'
        g2d.beginPath()
        g2d.arc(star.x, star.y, star.s * 1.45, 0, Math.PI * 2)
        g2d.fill()
        g2d.restore()
      }

      if (!dragging.value && !flight && !hoveredId) {
        lon += vx * 0.06
        lat = clampLat(lat + vy * 0.06)
        vy *= 0.94
        if (Math.abs(vy) < 0.002) vy = 0
      }
      if (flight) {
        const k = Math.min(1, (t - flight.t0) / flight.dur)
        const e = easeInOut(k)
        lon = flight.fromLon + flight.dLon * e
        lat = clampLat(flight.fromLat + flight.dLat * e)
        if (k >= 1) flight = null
      }
      raf = requestAnimationFrame(draw)
    }

    const pick = (x, y) => {
      let best = null
      let bd = Infinity
      for (let i = 0; i < hitN; i++) {
        const p = hitPool[i]
        const dx = p.x - x
        const dy = p.y - y
        const d = Math.sqrt(dx * dx + dy * dy)
        if (d < p.r && d < bd) { bd = d; best = p }
      }
      return best
    }

    const clearHover = () => {
      hoveredId = ''
      if (canvasEl.value) canvasEl.value.style.cursor = ''
      emit('pin-hover', null)
    }

    const onDown = e => {
      canvasEl.value.setPointerCapture(e.pointerId)
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (pointers.size === 2) {
        const [a, b] = pointers.values()
        pinchDist = Math.hypot(a.x - b.x, a.y - b.y)
        pointer = null
        dragging.value = false
        moved = 99
        vx = vy = 0
        if (hoveredId) clearHover()
        return
      }
      if (pointers.size > 2) return
      dragging.value = true
      moved = 0
      pointer = { x: e.clientX, y: e.clientY }
      vx = vy = 0
      if (hoveredId) clearHover()
    }

    const onMove = e => {
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (pointers.size === 2) {
        const [a, b] = pointers.values()
        const d = Math.hypot(a.x - b.x, a.y - b.y)
        if (d > 0 && pinchDist > 0) setZoom(zoom * (d / pinchDist))
        if (d > 0) pinchDist = d
        return
      }
      if (pointers.size > 2) return
      const rect = canvasEl.value.getBoundingClientRect()
      const x = e.clientX - rect.left
      const y = e.clientY - rect.top
      if (pointer) {
        const dx = e.clientX - pointer.x
        const dy = e.clientY - pointer.y
        const k = radius() * 0.02
        moved += Math.abs(dx) + Math.abs(dy)
        lon -= dx / k
        lat = clampLat(lat + dy / k)
        vx = -dx / k * 16
        vy = dy / k * 16
        pointer = { x: e.clientX, y: e.clientY }
        return
      }
      const found = pick(x, y)
      const id = found ? found.station.id : ''
      if (id === hoveredId) return
      hoveredId = id
      canvasEl.value.style.cursor = found ? 'pointer' : ''
      emit('pin-hover', found ? found.station : null)
    }

    const onUp = e => {
      pointers.delete(e.pointerId)
      if (pointers.size >= 1) {
        const [p] = pointers.values()
        pointer = p
        pinchDist = 0
        dragging.value = true
        return
      }
      dragging.value = false
      pointer = null
      pinchDist = 0
      if (moved >= 5) return
      const rect = canvasEl.value.getBoundingClientRect()
      const x = e.clientX - rect.left
      const y = e.clientY - rect.top
      const found = pick(x, y)
      if (found) return emit('pin-click', found.station)
      const c = countryAt(x, y)
      emit(c ? 'country-click' : 'blank-click', c || null)
    }

    const onLeave = () => {
      pointer = null
      pointers.clear()
      pinchDist = 0
      dragging.value = false
      if (hoveredId) clearHover()
    }

    const setZoom = z => {
      zoom = Math.max(0.75, Math.min(3.4, z))
    }

    const onWheel = e => {
      setZoom(zoom * (e.deltaY > 0 ? 0.92 : 1.08))
    }

    const flyTo = (toLat, toLon) => {
      flight = {
        t0: performance.now(),
        dur: 900,
        fromLon: lon,
        fromLat: lat,
        dLon: shortestDelta(lon, toLon),
        dLat: toLat - lat
      }
    }

    onMounted(() => {
      g2d = canvasEl.value.getContext('2d')
      resize()
      window.addEventListener('resize', resize)
      raf = requestAnimationFrame(draw)
    })

    watch(() => props.focus, f => { if (f) flyTo(f.lat, f.lng) })

    onBeforeUnmount(() => {
      cancelAnimationFrame(raf)
      window.removeEventListener('resize', resize)
    })

    return { canvasEl, dragging, onDown, onMove, onUp, onLeave, onWheel }
  }
}
</script>

<style scoped>
.globe {
  width: 100%;
  height: 100%;
  display: block;
  touch-action: none;
  cursor: grab;
}

.globe.is-grabbing {
  cursor: grabbing;
}
</style>
