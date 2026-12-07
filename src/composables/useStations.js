import { computed, ref, watch } from 'vue'

const FAV_KEY = 'bs-radio:favorites'
const PROVEN_KEY = 'bs-radio:proven-only'

export function useStations() {
  const stations = ref([])
  const countries = ref([])
  const loading = ref(true)
  const error = ref('')
  const group = ref('all')
  const query = ref('')
  const favorites = ref(new Set(JSON.parse(localStorage.getItem(FAV_KEY) || '[]')))
  // 未实测的台只是没验过，不等于播不了：默认全展示（空心点），
  // 想只听坐实的可切「只看可播」，选择记忆在本地
  const provenOnly = ref(localStorage.getItem(PROVEN_KEY) === '1')
  watch(provenOnly, on => localStorage.setItem(PROVEN_KEY, on ? '1' : '0'))

  const load = async () => {
    try {
      const [w, s] = await Promise.all([
        fetch('data/world.json').then(r => r.json()),
        fetch('data/stations.json').then(r => r.json())
      ])
      countries.value = w.countries
      stations.value = s
      // 一条可用线路都没探通（比如探针还没跑过）时别把整颗星球清空
      if (!s.some(x => x.proven)) provenOnly.value = false
    } catch (e) {
      error.value = '电台数据未生成，请先执行 node tools/build-data.mjs'
    } finally {
      loading.value = false
    }
  }

  // 台站数据里只有国家代码（US/JP），搜索却常输入国家名（America/Japan）
  const countryNames = computed(() => {
    const m = new Map()
    for (const c of countries.value) if (c.iso) m.set(c.iso, (c.name || '').toLowerCase())
    return m
  })

  const visible = computed(() => {
    const q = query.value.trim().toLowerCase()
    return stations.value.filter(s => {
      if (provenOnly.value && !s.proven) return false
      if (group.value === 'zh') {
        if (!s.zh) return false
      } else if (group.value !== 'all' && s.group !== group.value) return false
      if (!q) return true
      return (
        s.name.toLowerCase().includes(q) ||
        (s.place || '').toLowerCase().includes(q) ||
        s.country.toLowerCase().includes(q) ||
        (countryNames.value.get(s.country) || '').includes(q) ||
        (s.tags || []).some(t => t.toLowerCase().includes(q))
      )
    })
  })

  const byPlace = computed(() => {
    const map = new Map()
    for (const s of visible.value) {
      const key = s.place || s.country
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(s)
    }
    return map
  })

  const toggleFavorite = id => {
    const next = new Set(favorites.value)
    next.has(id) ? next.delete(id) : next.add(id)
    favorites.value = next
    localStorage.setItem(FAV_KEY, JSON.stringify([...next]))
  }

  // 分组数字跟着「只看可播」一起变：写着「音乐台 800」却只列得出 300，那数字就不算话
  const countable = computed(() => (provenOnly.value ? stations.value.filter(s => s.proven) : stations.value))
  const hidden = computed(() => stations.value.length - countable.value.length)
  const counts = computed(() => {
    const n = g => countable.value.filter(s => s.group === g).length
    return {
      all: countable.value.length,
      zh: countable.value.filter(s => s.zh).length,
      music: n('music'),
      news: n('news'),
      talk: n('talk'),
      sports: n('sports')
    }
  })

  return {
    stations, countries, loading, error, group, query, favorites, provenOnly, hidden,
    visible, byPlace, counts, load, toggleFavorite
  }
}
