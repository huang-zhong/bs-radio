# 星声台 · bs-radio

转动地球听广播。一颗用 Canvas 画的旋转地球，每个光点是一台真实的公开网络电台；拖动旋转、滚轮缩放、点一块陆地列出当地电台，点光点即听。

仿照同目录的 `bs-iptv` 而作，把「视频直播」换成了「音频电台」，并保留了那套「实测能播才敢说能播」的数据管线。

## 功能

- **地球**：正射投影 3D 地球，自然地球 1:110m 国界；光点按电台档位分三档大小，低倍率下自动聚合；悬停浮卡、点击国家高亮并列出该国电台。
- **电台**：来自 [radio-browser.info](https://www.radio-browser.info/) 公开目录，另配一份本地种子源（`tools/seed/zh-stations.json`，央广/CRI 等官方线路），覆盖两百多个国家和地区；按「全部 / 中文台 / 音乐 / 新闻 / 谈话 / 体育」分组，支持按台名、城市、国家代码、风格标签搜索。
- **播放**：HTML5 `<audio>` 直出 MP3 / AAC / OGG；HLS 电台用 [hls.js](https://github.com/video-dev/hls.js) 播放。跨源流统一走同源 `/proxy`，绕开 CORS 与混合内容限制。
- **沉浸收听**：收听舞台用 Web Audio `AnalyserNode` 取真实频谱画环形声波；没有声音数据时只画静止的调谐盘，不拿装饰冒充频谱。
- **诚实标记**：只有在本机真正拉到过字节的线路才标「实测能播」。本机没实测通的台在地球上画成空心圈，悬停/列表里写明原因（链接失效 / 域名失效 / 源站连不上 / 跨境链路不通 / 本机没实测过）。默认全部展示（未实测为空心圈），顶栏「只看可播」可一键只留实测能播的。
- **其它**：收藏（localStorage）、随机收听、上一台/下一台、音量记忆、桌面快捷键（`Esc` 收面板、`空格` 暂停、`M` 静音）、移动端手势（单指旋转、双指捏合缩放）、全屏收听舞台。

## 快速开始

需要 Node.js 20+（本地用 Node 26 开发）。

```bash
npm install

# 1. 抓目录：radio-browser 全量公开电台（按国家分页，约 10–30 分钟，取决于网络）
npm run fetch

# 2. 预打包：配额、合并同台多线路、地理落点，生成 public/data/stations.json
npm run build:data

# 3. 实测：只信真正拉回的字节。先小预算铺开每台第一条线路
npm run probe -- --primary --budget=3600

# 4. 带实测结论重建（可重复执行，缓存按 URL 累计）
npm run build:data

# 5. 开发服务器（NOSYNC=1 关掉内置的每日自动同步，测试时建议开）
NOSYNC=1 npm run serve
```

生产预览：`npm run build && npm run preview`（默认 `http://127.0.0.1:5000`，静态托管 `dist` 并挂上同一套 `/proxy`）。

`public/data/` 与 `.tmp-research/` 都是生成物，已在 `.gitignore` 中忽略。新克隆的仓库必须走一遍上面的数据流程，界面才有电台可听。

## 数据管线

```
radio-browser API ──fetch──▶ .tmp-research/radio/stations-raw.json
        │                              │
        │                       build-data（预打包）
        │                              ▼
        │                     public/data/stations.json
        │                              │
        │                       probe（实测线路）
        │                              ▼
        │                     .tmp-research/radio/quality.json
        │                              │
        └──────────────────────▶ build-data（终版）──▶ public/data/{stations,world}.json
```

### 抓取（`tools/fetch-radio-browser.mjs`）

一次性拉全库（~7 万台、数十 MB）在当前网络下会被中间层重置，因此按国家取「点播量最高的前 3 页」：每页 1000 行、`order=clickcount`，每个国家抓到就落盘为 `by-country/XX.json`，中断后重跑会跳过已抓国家；`de1`/`de2` 镜像轮换，失败退避重试，最后按 `stationuuid` 合并去重。每日同步用 `FETCH_REFRESH=1` 整轮重抓。

### 打包（`tools/build-data.mjs`）

- 只留浏览器放得动的格式（MP3/AAC/OGG/Opus/FLAC/HLS），丢掉 `.pls/.m3u/.asx` 播放列表与 IPv6 字面量地址。
- 同一台常挂 64k/128k 多条记录：按「归一化台名 + 国家代码」合并成一条，线路合起来排序；名字太短（如 `Radio 1`）不合并，避免误伤。
- 每国设置配额（美国、中国、巴西等大国更多），总量上限 15000 台，每国至少留 1 台。radio-browser 的点击分对中文台系统性偏低，CN/TW/HK/MO 在国家配额内不受全局总量截断，否则上千个候选只剩几十个能进实测。
- `tools/seed/zh-stations.json` 是随仓库维护的种子源，字段与 radio-browser 原始记录一致（央广 15 个频道 + 环球资讯），与目录数据一起合并、实测、去重。
- `tools/geo/cn-cities.json` 是从 GeoNames `cities15000` 生成的港澳台与内地城市词典（含中文名、拼音名、省份别名），由 `tools/gen-zh-cities.mjs` 生成，用法见脚本头部注释。
- 落点优先用台站自带的经纬度。没有坐标的中文台按台名/省份里的地名匹配 `tools/geo/cn-cities.json`（GeoNames 城市词典，带中文名）落到真实城市；匹配不上但在省名可辨的，按省份锚点散布。其余无坐标台按国界多边形在国土内确定性均匀撒点（uuid 播种，可重复），不再一律哈希进各国前 60 大城市——那会把几十个台堆成一簇。所有落点都用国界多边形检查，避免把光点扔进海里；港澳地界小，单独做微距散布。
- 每条线路按实测结论排序：实测能播 > 没测过 > 已失效；有备用线路时最多带 3 条。失效但 72 小时内曾能播的算「缓冲撑住」，不立刻判死。
- 输出里只有 `proven: true` 的台会画成实心光点；`dead` 字段给前端解释为什么是空心圈。

### 实测（`tools/probe-streams.mjs`）

- 只认真正拉回来的字节：跟随跳转、带浏览器 UA、`Icy-MetaData: 0`，读取最多 128KB / 2.5 秒，统计 TTFB 与吞吐；HLS 要求清单以 `#EXTM3U` 开头，并继续拉到第一个分片验证。
- 12 小时内测过的线路默认跳过；`--all` 全量重测、`--new` 只测新的、`--primary` 只测每台第一条、`--budget=秒` 设墙钟上限、`--conc=20` 并发。
- 超时/连接重置等暂态失败按「strikes」累计，给 72 小时缓冲；硬失败（404、防盗链、根本不是流）直接判失效。
- 结果按 URL 缓存在 `quality.json`，中断也不白跑。

### 每日同步（`tools/daily-sync.mjs` + `tools/auto-sync.mjs`）

`npm run sync` 跑一轮「抓取 → 预打包 → 实测（默认预算 90 分钟）→ 重建」。开发服务器和 `npm run preview` 启动时会把每日同步排上（默认 03:40，`SYNC_AT=hh:mm` 可改；`NOSYNC=1` 关闭），服务重启时若距上次成功同步超过 30 小时（`SYNC_CATCHUP_H`）会补一轮。任一步失败就不覆盖上一版数据，界面不会出现「源没了」的空星球。同步流水账写在 `.tmp-research/sync-log.jsonl`。

## 播放与代理

源站几乎不发 CORS 头，浏览器直接 `<audio>` 跨源播放会被拦。`tools/stream-proxy.mjs` 提供同源 `/proxy?u=...`：

- 允许的主机列表**只**来自 `public/data/stations.json` 里的线路域名，相当于把可代理范围钉死在电台源上。
- 解析域名时拒绝私网/回环/链路本地地址，防 SSRF；重定向同样逐跳校验。
- HLS 清单里的相对地址会改写成继续走 `/proxy`；分片原样管道转发，不缓存、不压缩。
- 开发服务器与 `tools/serve.mjs` 共用同一份实现。

代理只解决「能不能连」，不解决「源站是否还活着」——那由探针的实测结论回答。

## 项目结构

```
tools/
  fetch-radio-browser.mjs   按国家分页抓公开目录
  build-data.mjs            清洗、合并、配额、地理落点、打包
  probe-streams.mjs         线路实测（直链 + HLS）
  seed/zh-stations.json     中文台种子源（央广/CRI 官方线路）
  daily-sync.mjs            每日一轮同步
  auto-sync.mjs             进程内定时调度
  stream-proxy.mjs          /proxy 转发（白名单 + 私网拦截 + 清单改写）
  serve.mjs                 生产预览：dist + /proxy + gzip
  gen-zh-cities.mjs         从 GeoNames 城市数据生成中文城市词典
  geo/                      world.json 国界、cities-top.json 城市表、cn-cities.json 中文城市词典
src/
  App.vue                   地球、面板、播放条、舞台的总装
  components/GlobeCanvas.vue
  components/TopBar.vue / StationPanel.vue / PlayerBar.vue
  components/ListenStage.vue / StationLogo.vue
  composables/useStations.js 过滤、分组、收藏、只看可播
  composables/usePlayer.js   音频播放、HLS、换线重试、真实频谱
  lib/globe.js               投影与多边形命中
  lib/constants.js           分组/死因文案/提示
public/
  data/                     生成物（不入库）
```

## 已知限制

- 电台元数据与流地址来自公开目录，版权归各电台；本项目只做目录聚合与播放跳转，不转存音频。城市坐标与国界数据分别来自 GeoNames（CC BY 4.0）与 Natural Earth（公有领域）。
- 能否播放高度依赖你的网络出口：境外源被掐时，地球上和国内源看起来一样正常，区别只在空心/实心与死因徽标。
- 探针只验证「本机当前能连上并拉到字节」，不保证长时间稳定；播放器仍会在断流时自动重连或换线路。
- HLS 音频需要 MSE；iOS Safari 走原生 HLS 兜底。个别老式 Shoutcast v1 源（ICY 状态行）可能被 Node 的 fetch 拒绝，探针会记为不可用。
- 首次构建没有实测数据时，所有台都会显示为空心圈；走完 `probe` 后实心圈才是本机实测能播的。
