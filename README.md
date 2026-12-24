# bili-live-invisible

Bilibili 直播间隐身与追踪拦截工具（v3.0.0）。通过四通道网络中间件（`fetch`、`XMLHttpRequest`、`sendBeacon`、`WebSocket`）屏蔽埋点上报，并对弹幕 WebSocket 鉴权载荷执行匿名化（`uid` 归零），支持单一 TypeScript 源码构建为 4 种分发形态。

> **隐私边界声明**：本工具仅在浏览器请求/载荷层屏蔽追踪上报与改写弹幕鉴权字段，**不会剥离或篡改 `SESSDATA` 等 Cookie**，也无法实现服务端绝对隐身。

## 安装方式与优先级

1. **首选 — 独立用户脚本**：`bili-live-invisible.user.js`（Tampermonkey / Violentmonkey，`@run-at document-start`，最早介入页面初始 `WebSocket`）。
2. **Bilibili Evolved UMD 插件**：`bilibili-evolved/live.invisibleView.full.js`（通过 URL 安装）。
3. **Bilibili Evolved 面板插件**：`bilibili-evolved-plugin/installable/bili-live-invisible.be-plugin.js`（面板粘贴安装）。
4. **Bilibili Evolved 组件源码**：`bilibili-evolved-plugin/registry/lib/components/live/bili-live-invisible/`（源码集成）。

> **重要提示**：在 Bilibili Evolved 中加载时，请将**脚本加载模式设为「同时」**，或直接搭配独立用户脚本，以覆盖进入直播间初期建立的 `WebSocket` 连接。

## 核心能力与 v3.0.0 契约

- **分层规则拦截（`src/rules.ts`）**：共 9 条规则，分为 `analytics`（默认启用，6 条）与 `high-risk`（默认关闭，3 条）。
  - `analytics`：`bili-data-log`、`bilivideo-data-log`、`live-trace`、`tracker-conf`、`rum-collect`、`hdslb-log`（排除静态资源后缀）。
  - `high-risk`：`x-report-beacon`、`msg-report`、`heartbeat-http`（仅在 `blockHighRisk: true` 时启用）。
- **16B 弹幕包头校验与改写（`src/protocol.ts`）**：大端读取 16 字节包头（`packetLen`、`headerLen`、`protoVer`、`operation`、`seq`）；跳过压缩帧（`protoVer` 为 2 或 3）与非鉴权帧（`operation !== 7`）；仅对未压缩鉴权帧（`protoVer` 为 0 或 1 且 `operation === 7`）改写 JSON 并重算包长。
- **四通道中间件（`src/channels.ts`）**：保留 `Request` 完整属性与 `duplex`、非 GET/HEAD 不可读流安全回落、`XHR` 异步推进 `readyState`（2 → 3 → 4）及 `abort()` 竞态与实例复用自身属性清理、`sendBeacon` 拦截与 `WebSocket` 原型 `send` 防绕过、相对 WS URL 解析及静态常量契约。
- **幂等控制器与卸载（`src/runtime.ts`）**：支持 `installInvisible`、`reloadInvisible`、`uninstallInvisible`；晚加载且未标记早期注入时会输出一次性温和告警；`uninstall()` 按逆序还原 4 个通道并清理 `window.__BILI_INVISIBLE__`。
- **BE 沙箱与卸载契约**：两个 BE 插件产物（`live.invisibleView.full.js` 与 `bili-live-invisible.be-plugin.js`）均兼容 Bilibili Evolved 真实 `loadFeatureCode` 沙箱（仅注入 `exports` 与 `unsafeWindow`），且 `setup()` 均返回 `{ api, uninstall() }` 卸载句柄。

## 默认配置（`DEFAULT_CONFIG`）

| 配置项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | 总开关 |
| `blockAnalytics` | `boolean` | `true` | 拦截 `analytics` 分层规则 |
| `blockHighRisk` | `boolean` | `false` | 拦截 `high-risk` 分层规则（可能影响观看状态） |
| `anonymizeWsAuth` | `boolean` | `true` | 匿名化弹幕 WebSocket 鉴权载荷中的 `uid` |
| `rewriteRoomAuth` | `boolean` | `false` | 改写房间鉴权字段（`group` 置空，含 `uid` 时归零） |
| `rewriteRoomId` | `boolean` | `false` | 替换请求/载荷中的房间号字段 |
| `maskRoomId` | `string` | `''` | 目标房间号（仅接受 `''` 或纯数字字符串） |
| `debug` | `boolean` | `false` | 输出调试日志 |
| `notifyLateLoad` | `boolean` | `true` | 晚于 `interactive`/`complete` 加载时提示 |

## 调试与统计 API（`window.__BILI_INVISIBLE__`）

- `rules`（只读）：返回 `Array<{ name, tier }>` 规则清单。
- `version`（只读）：`'3.0.0'`。
- `getConfig()`：返回当前配置快照。
- `set(key, value)`：校验并更新单个配置项，返回布尔值。
- `getStats()`：返回拦截与改写统计（`blockedFetch`、`blockedXhr`、`blockedBeacon`、`rewrittenWsAuth`、`skippedCompressedWs`、`skippedNonAuthWs`、`matchedRules`）。
- `reload(nextConfig?)`：重载配置并刷新运行时状态。
- `uninstall()`：逆序还原四通道并移除全局句柄。

## 本地构建与测试

```bash
node scripts/build.mjs
node tests/rewrite.test.cjs
```

源码采用可被 Node 24 `stripTypeScriptTypes({ mode: 'strip' })` 直接剥离的 TypeScript 子集，并兼顾 ESLint + Prettier 规范；构建产物单文件体积门禁为 **`< 20,480 B`（20 KiB 门禁）**，且 Bilibili Evolved（BE）组件源码已改为多文件模块化结构。测试套件已覆盖 30 项独立沙箱与对抗回归用例（`tests/sandbox.cjs` + `tests/rewrite.test.cjs` + `tests/be.test.cjs`，统一入口 `node tests/rewrite.test.cjs`）。
