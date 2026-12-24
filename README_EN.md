# bili-live-invisible

A privacy and telemetry-blocking toolkit for Bilibili live rooms (v3.0.0). It intercepts `fetch`, `XMLHttpRequest`, `sendBeacon`, and `WebSocket` to block analytics requests and anonymize danmaku WebSocket auth payloads (`uid` to `0`), built from a single TypeScript source into four distribution targets.

> **Privacy boundary**: This tool only blocks tracking requests and rewrites danmaku auth fields in the client transport layer. It **does not strip or alter cookies (`SESSDATA`)** and cannot guarantee server-side invisibility.

## Installation & Priority

1. **Recommended — Standalone Userscript**: `bili-live-invisible.user.js` (Tampermonkey / Violentmonkey, `@run-at document-start` for earliest `WebSocket` interception).
2. **Bilibili Evolved UMD Plugin**: `bilibili-evolved/live.invisibleView.full.js` (install via URL).
3. **Bilibili Evolved Panel Plugin**: `bilibili-evolved-plugin/installable/bili-live-invisible.be-plugin.js` (paste into plugin panel).
4. **Bilibili Evolved Component Source**: `bilibili-evolved-plugin/registry/lib/components/live/bili-live-invisible/`.

> **Important**: In Bilibili Evolved, set the script loading mode to **Simultaneous** (同时), or pair with the standalone userscript, so initial room `WebSocket` connections are covered.

## Architecture Highlights (v3.0.0)

- **Tiered Rules (`src/rules.ts`)**: 9 rules split into `analytics` (6 rules, enabled by default) and `high-risk` (3 rules, disabled by default).
  - `analytics`: `bili-data-log`, `bilivideo-data-log`, `live-trace`, `tracker-conf`, `rum-collect`, `hdslb-log` (excluding static asset extensions).
  - `high-risk`: `x-report-beacon`, `msg-report`, `heartbeat-http` (active only when `blockHighRisk: true`).
- **16-Byte Header Validation (`src/protocol.ts`)**: Reads big-endian headers (`packetLen`, `headerLen`, `protoVer`, `operation`, `seq`), skips compressed frames (`protoVer` 2 or 3) and non-auth frames (`operation !== 7`), and rewrites JSON only for uncompressed auth frames (`protoVer` 0 or 1, `operation === 7`).
- **Four-Channel Middleware (`src/channels.ts`)**: Preserves `Request` metadata and `duplex`, safely falls back on non-GET/HEAD unreadable streams, advances blocked `XHR` through `readyState` 2 -> 3 -> 4 with `abort()` race and reuse own-property cleanup, intercepts `sendBeacon`, and guards `WebSocket` prototype `send` bypasses, relative WS URLs, and constants.
- **Idempotent Runtime (`src/runtime.ts`)**: Provides `installInvisible`, `reloadInvisible`, and `uninstallInvisible`, warns once on late injection without an early mark, and restores channels in reverse order on `uninstall()`.
- **BE Sandbox & Teardown Contract**: Both BE artifacts (`live.invisibleView.full.js` and `bili-live-invisible.be-plugin.js`) work in Bilibili Evolved's real `loadFeatureCode` sandbox (only `exports` and `unsafeWindow` injected), and `setup()` returns `{ api, uninstall() }`.

## Default Configuration (`DEFAULT_CONFIG`)

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | Master toggle |
| `blockAnalytics` | `boolean` | `true` | Block `analytics` tier rules |
| `blockHighRisk` | `boolean` | `false` | Block `high-risk` tier rules |
| `anonymizeWsAuth` | `boolean` | `true` | Zero `uid` in danmaku WebSocket auth payloads |
| `rewriteRoomAuth` | `boolean` | `false` | Clear `group` (and zero `uid` if present) in room auth payloads |
| `rewriteRoomId` | `boolean` | `false` | Replace room ID fields in requests/payloads |
| `maskRoomId` | `string` | `''` | Replacement room ID (`''` or digits only) |
| `debug` | `boolean` | `false` | Emit debug logs |
| `notifyLateLoad` | `boolean` | `true` | Warn once when loaded at `interactive` or `complete` |

## Runtime API (`window.__BILI_INVISIBLE__`)

- `rules` (read-only) — Returns `Array<{ name, tier }>`.
- `version` (read-only) — `'3.0.0'`.
- `getConfig()` — Returns the current configuration object.
- `set(key, value)` — Validates and updates a configuration key.
- `getStats()` — Returns interception and rewrite counters (`blockedFetch`, `blockedXhr`, `blockedBeacon`, `rewrittenWsAuth`, `skippedCompressedWs`, `skippedNonAuthWs`, `matchedRules`).
- `reload(nextConfig?)` — Reloads configuration and refreshes active hooks.
- `uninstall()` — Restores all four channels in reverse order and deletes the global handle.

## Build & Test

```bash
node scripts/build.mjs
node tests/rewrite.test.cjs
```

Source files use a Node 24 `stripTypeScriptTypes({ mode: 'strip' })`-compatible TypeScript subset aligned with ESLint + Prettier, enforcing a single-file bundle gate of **`< 20,480 B` (20 KiB gate)**, with Bilibili Evolved (BE) component sources organized in a multi-file modular structure. The test suite covers 30 isolated sandbox and adversarial regression cases (`tests/sandbox.cjs` + `tests/rewrite.test.cjs` + `tests/be.test.cjs`, unified entry `node tests/rewrite.test.cjs`).
