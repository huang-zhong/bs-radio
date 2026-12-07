const { defineConfig } = require('@vue/cli-service')

// stream-proxy 是 ESM，vue.config.js 是 CJS，用缓存的动态 import 衔接
const loadProxy = (() => {
  let p = null
  return () => (p ||= import('./tools/stream-proxy.mjs').then(m => {
    m.loadAllowedHosts()
    return m
  }))
})()

module.exports = defineConfig({
  transpileDependencies: true,
  // dist 会被 tools/serve.mjs 直接对外托管，不带 source map 免得把源码一起公开
  productionSourceMap: false,
  devServer: {
    allowedHosts: ['.trycloudflare.com'],
    setupMiddlewares(middlewares) {
      // 开发服务器起来后把每日同步排上（NOSYNC=1 可关）。同步在独立子进程里跑
      import('./tools/auto-sync.mjs').then(m => m.startAutoSync())
      middlewares.unshift({
        name: 'stream-proxy',
        middleware: (req, res, next) => {
          if (!String(req.url).startsWith('/proxy')) return next()
          loadProxy().then(m => m.streamProxy(req, res, next))
        }
      })
      return middlewares
    }
  }
})
