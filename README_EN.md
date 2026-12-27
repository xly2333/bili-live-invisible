# bili-live-invisible

A privacy and telemetry-blocking toolkit for Bilibili live rooms (v3.0.2). It intercepts `fetch`, `XMLHttpRequest`, `sendBeacon`, and `WebSocket` to block analytics requests and anonymize danmaku WebSocket auth payloads (`uid` to `0`), built from a single TypeScript source into four distribution targets.

> **Privacy boundary**: This tool only blocks tracking requests and rewrites danmaku auth fields in the client transport layer. It **does not strip or alter cookies (`SESSDATA`)** and cannot guarantee server-side invisibility.

**Before upgrading to 3.0.2, remove old standalone scripts, plugins and components. Refresh all open live pages after installation.** Older wrappers can retry a POST on disconnect. A warning identifies detected conflicts, but the new controller cannot prevent retries inside an old wrapper.

## Choose one installation

| Distribution | Path | Use |
| --- | --- | --- |
| Standalone userscript | `bili-live-invisible.user.js` | Install in Tampermonkey or Violentmonkey for `document-start` |
| BE UMD plugin | `bilibili-evolved/live.invisibleView.full.js` | External Bilibili Evolved plugin |
| BE panel plugin | `bilibili-evolved-plugin/installable/bili-live-invisible.be-plugin.js` | External Bilibili Evolved plugin |
| BE component source | `bilibili-evolved-plugin/registry/lib/components/live/bili-live-invisible/` | Compile in the upstream project for component lifecycle controls |

**Tampermonkey users** can enable Developer mode or Allow user scripts in the browser's extension settings, then select **Instant** under **Settings → Experimental → Injection Mode**. This reduces the risk of asynchronous injection missing player startup and the initial WebSocket handshake.

The **Paste feature links** field (粘贴功能链接) accepts only direct URLs that return JavaScript, one per line. Never paste source code there. Use the local file import control for a downloaded `.js`. Refresh the live room after installation. **Refresh after removing a BE plugin as well.** BE 2.12.0 deletes the stored record without invoking the returned uninstall handle.

Simultaneous (同时) waits for `DOMContentLoaded` while the document is loading. At `interactive` or later it starts loading asynchronously. Delayed (延后) waits for the window `load` event or starts asynchronously at `complete`. Either mode can miss early requests and previously cached methods. Choose the standalone userscript for early coverage. Exact ordering still depends on the userscript manager.

All four distributions check the HTTPS room prefixes in BE 2.12.0's `liveUrls`, including numeric and `blanc/` rooms. The userscript checks the path after its host-level `@match`. Install one distribution. Distributions of the same version share one controller per page. Different versions cannot share a controller.

Registration and `reload()` restore a missing `window.__BILI_INVISIBLE__` on an active controller. They leave external replacements and accessors alone. If only the shared symbol disappears, the current API can reconnect the controller. Refresh if both disappear.

On same-document SPA navigation, installed hooks pass new requests through outside live rooms. Component `reload()` releases its registration on exit and installs it on entry. When entering a room from a page with no hooks, refresh the page or trigger component `reload()`.

## Behavior and limits

- Seven analytics rules are enabled by default. Three high-risk rules require opt-in. Rules inspect parsed hostnames and paths, skip static extensions and omit URLs from debug logs.
- `room-entry-action` blocks `api.live.bilibili.com/xlive/web-room/v1/index/roomEntryAction` and its subpaths. Fetch and XHR simulate `{"code":0}`. `sendBeacon` returns `true`. Disable `blockAnalytics` or `enabled` to let the report through. This rule leaves user info, chat history, the gift panel and playback endpoints alone.
- Blocked HTTP requests receive simulated success responses. Aborted fetches preserve the original reason, falling back to `AbortError` if absent. Native network errors propagate without retries.
- Fetch captures options and settings at call time. XHR registers its snapshot before native `open()` and restores the previous generation on failure. Once the URL changes, the same settings apply to recognized bodies even if the OPENED callback disables the tool, leaves the room or uninstalls it. Probing small, immediately available text consumes the original Request. An explicit non-null `init.body` overrides it.
- JSON objects and arrays take precedence over forms. JSON and `+json` declarations select JSON exclusively. For a top-level object or direct object elements of an array, the script decodes Unicode escapes in names and rewrites each occurrence of a target field. Form keys may contain spaces and all duplicate target fields are handled.
- URL-only rewrites retain replayable `init.body` values. On Node 24.24.0, both native and wrapped Fetch send multipart bodies on both hops of 307/308 redirects. The second body uses a different boundary from the received Content-Type header, so server-side parsing fails. Streams and bodies already inside a native `Request` that need no body rewrite keep the original URL. This can leave the room ID visible.
- Danmaku requires WS(S), one label under `chat.bilibili.com` and the exact path `/sub`. This includes `zj-cn-live-comet.chat.bilibili.com`. Binary processing requires one operation-7 frame with a valid 16-byte header and version 0 or 1. Plain JSON must include `uid` and `roomid`. The allowlist now includes `queue_uuid`, `scene` and `support_ack`. By default only the authentication `uid` changes to zero. Root-path trackers, Blobs, compressed and concatenated frames pass through.

## Default Configuration (`DEFAULT_CONFIG`)

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | Master toggle |
| `blockAnalytics` | `boolean` | `true` | Block `analytics` tier rules |
| `blockHighRisk` | `boolean` | `false` | Block `high-risk` tier rules |
| `anonymizeWsAuth` | `boolean` | `true` | Zero `uid` in danmaku WebSocket auth payloads |
| `rewriteRoomAuth` | `boolean` | `false` | Clear `group` (and zero `uid` if present) in room auth payloads |
| `rewriteRoomId` | `boolean` | `false` | Replace room ID fields in requests/payloads |
| `maskRoomId` | `string` | `''` | Replacement room ID (empty or 1–16 digits in the safe integer range) |
| `debug` | `boolean` | `false` | Emit debug logs |
| `notifyLateLoad` | `boolean` | `true` | Warn once when loaded at `interactive` or `complete` |

## Runtime API (`window.__BILI_INVISIBLE__`)

- `rules` (read-only) — Returns `Array<{ name, tier }>`.
- `version` is `3.0.2`. `legacyConflict` reports legacy markers detected during installation.
- `getConfig()` — Returns the current configuration object.
- `set(key, value)` — Validates and updates a configuration key.
- `getStats()` — Returns interception and rewrite counters (`blockedFetch`, `blockedXhr`, `blockedBeacon`, `rewrittenWsAuth`, `skippedCompressedWs`, `skippedNonAuthWs`, `matchedRules`).
- `setConfig(next)` validates the full update. Unknown keys and invalid values return `false`. All consumers see the same configuration.
- `reload(nextConfig?)` updates settings. The API, rule entries and returned snapshots are frozen.
- `uninstall()` releases the userscript registration. It can also release a sole BE consumer if the userscript never registered. Each plugin setup handle releases its own consumer. The last release restores owned properties and preserves later wrappers.

## Build and test

Use Node.js 24 (tested with 24.24.0) and Git. Run the following commands at the repository root. The final command is optional and downloads a pinned historical distribution.

```bash
npm ci
node scripts/build.mjs
node scripts/build.mjs --check
node node_modules/typescript/bin/tsc --noEmit --strict
node tests/rewrite.test.cjs
npm run test:be
```

The build uses TypeScript 5.9.3 for AST parsing, scope-aware local renaming and type checks. It compares the normalized AST of each of the three scripts with its uncompressed counterpart and stops before writing on any mismatch. Both strict type checks, syntax and file gates run before publishing any outputs. `--check` compares all 12 generated files without writing. Each file must be under 20,480 bytes, encoded as UTF-8 without a BOM and end with LF. CR characters are rejected.

The standard suite uses loopback HTTP and reads Git revision `555d7ee` for the legacy comparison. It lists six SKIPs without BE input. Run `npm run test:be` for the full contract or supply a trusted offline factory map with `node tests/rewrite.test.cjs modules.json`.

## Final boundary behavior

The compactor keeps inferred names for anonymous class bindings in variables, default parameters, destructuring defaults, assignments, static blocks and static fields. Normalized AST comparison keeps observable inferred names and blocks a drift before any output is written.

Text beginning with an object or array is checked as JSON before a form fallback. Unchanged JSON keeps its exact bytes under `application/json`, `+json`, no declaration and `application/x-www-form-urlencoded`. A rewrite replaces only target value slices, preserving unrelated large integers, out-of-range exponents, nested numbers, escaped strings, whitespace and key order. Invalid JSON can use the non-JSON form strategy, while an explicit JSON MIME never falls back to a form parser.

Fetch preflight inherits `method`, `mode` and `cache` from the original Request before explicit overrides. Simulated XHR rejects `setRequestHeader()` after send, completion, abort or teardown until a successful `open()`. When the URL already matches the target but the body does not, leaving the room or unloading does not create an extra simulated send. XHR completes the captured body snapshot once.
