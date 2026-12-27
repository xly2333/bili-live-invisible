**升级到 3.0.2 前请移除旧版独立脚本、旧插件及旧组件，安装后刷新所有已打开的直播页。** 旧版包装器可能在断连后重复提交 POST。新版检测到旧标记时会发出中文告警，无法替旧脚本撤销重试。

在 HTTPS 数字直播间及 blanc 直播间拦截统计与信标请求，并处理弹幕 WebSocket 鉴权载荷。默认开启七条统计规则，关闭三条高风险规则。可通过 `window.__BILI_INVISIBLE__` 查看统计和修改配置。仅处理客户端请求，不能保证服务端隐身。

`room-entry-action` 拦截 `api.live.bilibili.com/xlive/web-room/v1/index/roomEntryAction` 及其子路径。Fetch 和 XHR 模拟 `{"code":0}`，`sendBeacon` 返回 `true`。关闭 `blockAnalytics` 或 `enabled` 可放行。

弹幕限 WS(S) 下 `chat.bilibili.com` 的单级子域和精确路径 `/sub`，包括地区节点。二进制限合法 16 字节头、版本 0 或 1、操作码 7 的单帧。纯 JSON 须含 `uid` 和 `roomid`，白名单新增 `queue_uuid`、`scene` 和 `support_ack`。默认只将鉴权 `uid` 归零。

此目录是上游组件源码，需编译集成。组件支持 entry、unload 与 reload。若选用外部插件，BE 的「粘贴功能链接」只接受直链 URL，本地 `.js` 使用文件导入入口。安装后刷新页面，卸载插件后也要刷新才能完全生效。

BE 2.12.0「同时」在 DOMContentLoaded 时开始异步加载，「延后」等待窗口 load。已到对应文档阶段则直接开始异步加载。两者都可能错过早期请求。需要 document-start 时请选择独立用户脚本。建议只安装一种形态，本次构建的四端误叠装时会共享控制器。

SPA 同文档离开直播间后，已安装的钩子对新请求透传。组件 `reload()` 会在离开时释放注册，回到房间时重新安装。若从未安装钩子的页面进入直播间，请刷新页面或触发组件 `reload()`。

Fetch 在调用时固定配置。XHR 在原生 `open()` 前登记本次配置，打开失败则恢复上一次状态。URL 已改写的请求即使在 `OPENED` 回调内关闭功能、离开直播页或卸载，也按原快照改写可识别的正文。文本探测会消费原生 Request 正文。

声明 JSON 或 `+json` 的文本只按 JSON 处理。对顶层对象及顶层数组中的直接对象，按 Unicode 转义解码键名并逐个替换重复目标值。表单允许键名含空格，会处理重复目标字段。

仅改 URL 时保留可重放的 `init.body`。Node 24.24.0 的原生 Fetch 和本工具在 307/308 重定向时都能发送两跳 multipart，但第二跳正文边界与实际请求头不符，服务端表单解析失败。若正文已封装在原生 `Request` 中且无需改写正文，或输入为上传流，则保留原 URL，房间号可能仍可见。

共享控制器活跃时，重新注册或 `reload()` 可恢复已删除的 `window.__BILI_INVISIBLE__`，保留第三方替换的对象或访问器。共享符号单独丢失时可从本版本 API 找回控制器。两者同时丢失时请刷新页面。

构建使用 TypeScript 5.9.3 解析 AST，按作用域缩短局部绑定名。写入前三份脚本分别与未压缩版本做归一化 AST 等价检查，任一差异都会阻止写入。

使用 Node 24 和 Git，在本仓库根目录依次执行 `npm ci`、`node scripts/build.mjs --check` 和 `node tests/rewrite.test.cjs`。使用 `npm run test:be` 联网加载已固定版本的 BE 2.12.0 模块补测六项契约。

### 最终边界行为

压缩器会保留变量、默认参数、解构默认值、赋值目标、静态块和静态字段中匿名类的可观察名称，归一化 AST 检查会在写入前阻止名称漂移。

正文先识别 JSON，再决定是否进入表单解析。无需改写的合法 JSON 在 `application/json`、`+json`、无声明和 `application/x-www-form-urlencoded` 下保留原文。需要改写时只替换目标字段切片，保留无关大整数、超范围指数、嵌套数字、转义字符串、空白和键顺序。显式 JSON 声明下的非法 JSON 不回退到表单解析。

Fetch 预校验继承原生 Request 的 `method`、`mode` 和 `cache`。模拟 XHR 在发送后、完成、abort 或卸载后拒绝 `setRequestHeader()`，直到成功重新 `open()`。当 URL 已匹配而正文未匹配时，离开直播间或卸载不会额外模拟发送。
