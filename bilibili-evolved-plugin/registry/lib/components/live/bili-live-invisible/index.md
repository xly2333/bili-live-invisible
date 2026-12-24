拦截直播间统计上报与信标请求，并匿名化 WebSocket 鉴权与敏感参数。仅处理浏览器侧请求与载荷，不修改服务端 Cookie 或账号状态。高风险规则（`blockHighRisk`）默认关闭，可通过 `window.__BILI_INVISIBLE__` 查看统计或调参。建议在 Bilibili Evolved 设置中将脚本加载模式设为「同时」，或搭配独立脚本使用。
