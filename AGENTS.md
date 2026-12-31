# AGENTS.md

B 站直播网页端隐身观看工具：同时作为单文件油猴脚本（`bili-live-invisible.user.js`）与 Manifest V3 独立浏览器扩展（`manifest.json` + `background.js`，直接复用同一份脚本，零代码重复）。

## 项目特有的坑
- **禁止改动 `@name` / `@namespace`**：必须保持 `Bilibili Live 隐身观看（含身份字段改写）` 与 `local.bili.live.invisible`，否则会破坏已装篡改猴脚本的原地升级。
- **弹幕 WS 鉴权帧无 `group` 键**：网页端 `wss://*.chat.bilibili.com:*/sub` 首帧含 `uid`/`roomid` 但不含 `group`；必须严格匹配 `/sub` 路径以放行 `*-live-tracker-*` WebRTC 信令。
- **XHR 复用清理与单次事件**：被拦 XHR 写入的自有属性必须在下次 `open()` 删除，否则遮蔽原型 getter；触发事件优先仅走 `dispatchEvent`，避免 `onload` 双触发。
- **零副作用导出**：CommonJS `require` 仅用于单测，不得自动执行 `install()` 污染 `globalThis`。
- **隐私红线**：严禁向仓库提交真实 HAR、Cookie、UID、`csrf` 或 `buvid`，单测一律使用假数据。

## 改前与提交规矩
- 写新函数、新规则前，先搜项目里有没有现成的，同一条规则只留一处。
- 提交被 `.git/hooks/pre-commit`（单文件 > 20 KB / ~5,000 token）拒了，照报错按功能拆文件再提交，严禁绕过。
- 改完后必跑 `node --check bili-live-invisible.user.js`、`node --check background.js`、`node tests/rewrite.test.cjs` 与 `node tests/extension.test.cjs`，并保持无 BOM UTF-8 + 纯 LF。
