# bili-live-invisible

Bilibili 直播间隐身与追踪拦截工具（v3.0.2）。通过四通道网络中间件（`fetch`、`XMLHttpRequest`、`sendBeacon`、`WebSocket`）屏蔽埋点上报，并对弹幕 WebSocket 鉴权载荷执行匿名化（`uid` 归零），支持单一 TypeScript 源码构建为 4 种分发形态。

> **隐私边界声明**：本工具仅在浏览器请求/载荷层屏蔽追踪上报与改写弹幕鉴权字段，**不会剥离或篡改 `SESSDATA` 等 Cookie**，也无法实现服务端绝对隐身。

**升级到 3.0.2 前请移除旧版独立脚本、旧插件及旧组件，安装后刷新所有已打开的直播页。** 旧版包装器可能在断连后重复提交 POST。新版检测到旧标记时会发出中文告警，无法替旧脚本撤销重试。

## 选择一种安装方式

| 形态 | 文件或目录 | 用途 |
| --- | --- | --- |
| 独立用户脚本 | `bili-live-invisible.user.js` | 需要尽早介入时，通过 Tampermonkey 或 Violentmonkey 安装，声明 `document-start` |
| BE UMD 插件 | `bilibili-evolved/live.invisibleView.full.js` | Bilibili Evolved 外部插件 |
| BE 面板插件 | `bilibili-evolved-plugin/installable/bili-live-invisible.be-plugin.js` | Bilibili Evolved 外部插件 |
| BE 组件源码 | `bilibili-evolved-plugin/registry/lib/components/live/bili-live-invisible/` | 供上游工程编译集成，可使用组件启停生命周期 |

**Tampermonkey 推荐设置**　先在浏览器扩展管理页开启开发者模式或「允许用户脚本」，再到「设置 → 实验性 → 注入模式」选择 **即时（Instant）**，减少异步注入晚于首屏播放器启动和弹幕 WS 握手的风险。

BE 的「粘贴功能链接」只接受能直接返回 JavaScript 的 URL，每行一条。请勿粘贴整段源码。已有本地 `.js` 时，请用本地文件导入入口选择文件。安装后刷新直播页。**卸载 BE 插件后也要刷新当前页面**，BE 2.12.0 删除保存记录时不会调用插件返回的卸载句柄。

「同时」模式在文档仍加载时等到 `DOMContentLoaded`，已到 `interactive` 或更晚则开始异步加载。「延后」等待窗口 `load`，已到 `complete` 则开始异步加载。两种模式都可能错过首屏请求和先前缓存的发送方法。需要早期覆盖时请选择独立版，实际执行顺序仍受脚本管理器影响。

四端只在 HTTPS 直播间运行，网址前缀遵循 BE 2.12.0 的 `liveUrls`，包括数字房间及 `blanc/数字`。用户脚本在 `@match` 选中主机后再检查路径。推荐只装一种。同版本四端误叠装时复用同一页面控制器。不同版本之间不共享控制器。

共享控制器活跃时，重新注册或 `reload()` 可恢复已删除的 `window.__BILI_INVISIBLE__`，保留第三方替换的对象或访问器。共享符号单独丢失时可从本版本 API 找回控制器。两者同时丢失时请刷新页面。

SPA 同文档离开直播间后，已安装的钩子对新请求透传。组件 `reload()` 会在离开时释放注册，回到房间时重新安装。若从未安装钩子的页面进入直播间，请刷新页面或触发组件 `reload()`。

## 行为和边界

- 七条统计规则默认开启，三条高风险规则默认关闭。仅按解析后的主机和路径匹配，静态资源后缀排除，日志不记录请求 URL。
- `room-entry-action` 拦截 `api.live.bilibili.com/xlive/web-room/v1/index/roomEntryAction` 及其子路径。Fetch 和 XHR 模拟 `{"code":0}`，`sendBeacon` 返回 `true`。关闭 `blockAnalytics` 或 `enabled` 可放行。用户信息、弹幕历史、礼物面板与播放地址接口不命中此规则。
- 已拦截的 HTTP 请求可获得模拟成功响应。已取消的 fetch 保留原中止原因，无原因时回退到 `AbortError`。需发送时，原生网络失败直接传给调用方，插件不重试。
- Fetch 在调用时固定配置。XHR 在原生 `open()` 前登记本次配置，打开失败则恢复上一次状态。URL 已改写的请求即使在 `OPENED` 回调内关闭功能、离开直播页或卸载，也按原快照改写可识别的正文。解析已就绪的小型文本时会消费原生 Request，显式提供非空 `init.body` 则覆盖原正文。具体限制见[审查记录](docs/CODE-REVIEW.md)。
- JSON 对象和数组优先于表单解析。声明 JSON 或 `+json` 的文本只按 JSON 处理。对顶层对象或数组中的直接对象，先解码键名的 Unicode 转义，再逐个替换重复目标值。表单允许键名含空格，会处理重复目标字段。
- 仅改 URL 时保留可重放的 `init.body`。Node 24.24.0 的原生 Fetch 和本工具在 307/308 重定向时都能发送两跳 multipart，但第二跳正文边界与实际请求头不符，服务端表单解析失败。若正文已封装在原生 `Request` 中且无需改写正文，或输入为上传流，则保留原 URL，房间号可能仍可见。
- 弹幕仅匹配 WS(S) 下 `chat.bilibili.com` 的单级子域及精确路径 `/sub`，包括 `zj-cn-live-comet.chat.bilibili.com`。二进制限合法 16 字节头、版本 0 或 1、操作码 7 的单帧。纯 JSON 须含 `uid` 和 `roomid`，白名单新增 `queue_uuid`、`scene`、`support_ack`。默认只将鉴权 `uid` 归零。根路径上的 tracker、Blob、压缩帧和拼接帧透传。

## 默认配置（`DEFAULT_CONFIG`）

| 配置项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | 总开关 |
| `blockAnalytics` | `boolean` | `true` | 拦截 `analytics` 分层规则 |
| `blockHighRisk` | `boolean` | `false` | 拦截 `high-risk` 分层规则（可能影响观看状态） |
| `anonymizeWsAuth` | `boolean` | `true` | 匿名化弹幕 WebSocket 鉴权载荷中的 `uid` |
| `rewriteRoomAuth` | `boolean` | `false` | 改写房间鉴权字段（`group` 置空，含 `uid` 时归零） |
| `rewriteRoomId` | `boolean` | `false` | 替换请求/载荷中的房间号字段 |
| `maskRoomId` | `string` | `''` | 目标房间号（留空或 1 至 16 位数字，数值须为安全整数） |
| `debug` | `boolean` | `false` | 输出调试日志 |
| `notifyLateLoad` | `boolean` | `true` | 晚于 `interactive`/`complete` 加载时提示 |

## 调试与统计 API（`window.__BILI_INVISIBLE__`）

- `rules`（只读）：返回 `Array<{ name, tier }>` 规则清单。
- `version` 为 `3.0.2`。`legacyConflict` 表示安装时检测到旧版标记。
- `getConfig()`：返回当前配置快照。
- `set(key, value)`：校验并更新单个配置项，返回布尔值。
- `getStats()`：返回拦截与改写统计（`blockedFetch`、`blockedXhr`、`blockedBeacon`、`rewrittenWsAuth`、`skippedCompressedWs`、`skippedNonAuthWs`、`matchedRules`）。
- `setConfig(next)` 一次校验并更新多项，未知键或非法值使整次更新返回 `false`。所有来源立即共享配置。
- `reload(nextConfig?)` 兼容原配置更新接口。API、规则条目和返回的快照均已冻结。
- `uninstall()` 释放独立版注册。在仅有一个 BE 使用者且未注册过独立版时也可释放该使用者。各插件的 `setup()` 句柄只释放自身，最后一个使用者退出时才恢复仍由本工具管理的属性。遇到后装包装器时保留该包装器。

## 本地构建与验证

使用 Node.js 24（实测 24.24.0）和 Git，在仓库根目录执行以下命令。最后一条可选，需联网读取固定历史构建。

```bash
npm ci
node scripts/build.mjs
node scripts/build.mjs --check
node node_modules/typescript/bin/tsc --noEmit --strict
node tests/rewrite.test.cjs
npm run test:be
```

构建使用 TypeScript 5.9.3 解析 AST，按作用域缩短局部绑定名。写入前三份脚本分别与未压缩版本做归一化 AST 等价检查，任一差异都会阻止写入。构建前先在内存检查源码、生成文件、两组严格类型和文件门禁。每个文件须小于 20,480 B，使用无 BOM UTF-8 和 LF，末尾保留 LF。`--check` 只读比对 12 个输出。

常规测试使用本机回环 HTTP，需要 Git 历史中的 `555d7ee` 作为混装对照。缺少真实 BE 输入时列出 6 项 SKIP。补测可用 `npm run test:be` 或离线传入工厂源码映射文件 `node tests/rewrite.test.cjs modules.json`。

## 最终边界行为

压缩器会保留变量、默认参数、解构默认值、赋值目标、静态块和静态字段中匿名类的可观察名称。归一化 AST 检查也会保留这些名称，在任何产物写入前阻止名称漂移。

以对象或数组开头的正文会先尝试识别 JSON，再决定是否进入表单解析。无需改写的合法 JSON 在 `application/json`、`+json`、无声明和 `application/x-www-form-urlencoded` 下均保留逐字节原文。需要改写时只替换目标字段切片，保留无关大整数、超范围指数、嵌套数字、转义字符串、空白和键顺序。显式 JSON 声明下的非法 JSON 不会回退到表单解析。

Fetch 预校验会继承原生 Request 的 `method`、`mode` 和 `cache`，再应用显式覆盖。模拟 XHR 在发送后、完成、abort 或卸载后拒绝 `setRequestHeader()`，直到成功重新 `open()`。当 URL 已匹配而正文未匹配时，离开直播间或卸载不会额外模拟发送，XHR 只完成已捕获的正文快照。
