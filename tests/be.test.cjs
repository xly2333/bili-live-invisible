'use strict'

const assert = require('node:assert/strict')
const { createSandbox, runInBeLoadFeatureCodeSandbox } = require('./sandbox.cjs')

function loadUmd(readRel, opts = {}) {
  const sb = createSandbox({ useUnsafeWindow: true, ...opts })
  const mod = { exports: {} }
  const code = readRel('bilibili-evolved/live.invisibleView.full.js')
  const modObj = sb.runScript(
    `(function(module, exports){ ${code} })(module, module.exports); module.exports`,
    'live.invisibleView.full.js',
    { module: mod, exports: mod.exports },
  )
  return { ...sb, plugin: modObj }
}

function loadBePlugin(readRel, opts = {}) {
  const sb = createSandbox({ useUnsafeWindow: true, ...opts })
  const plugin = sb.runScript(
    readRel('bilibili-evolved-plugin/installable/bili-live-invisible.be-plugin.js'),
    'bili-live-invisible.be-plugin.js',
  )
  return { ...sb, plugin }
}

async function runBeAndAdversarialTests({
  test,
  readRel,
  readBuf,
  flushXhr,
  loadUserScript,
  makeDanmakuFrame,
  decodeDanmakuFrame,
  SRC_NAMES,
  BANNED,
}) {
  // 5. All 3 Bilibili-Evolved artifacts
  await test('21 be-umd: setup, late-load warn once, block/ws, uninstall', async () => {
    const { sandbox, warns, plugin } = loadUmd(readRel, { readyState: 'complete' })
    assert.equal(plugin.name, 'live.invisibleView.full')
    const handle = await plugin.setup()
    assert.equal(warns.length, 1)
    const res = await sandbox.fetch('https://data.bilibili.com/log/umd')
    assert.deepEqual(await res.json(), { code: 0 })
    const ws = new sandbox.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    ws.send(makeDanmakuFrame({ uid: 555, roomid: 1 }, { op: 7 }))
    assert.equal(decodeDanmakuFrame(ws.__sent[0]).json.uid, 0)
    handle.uninstall()
    assert.equal(sandbox.__BILI_INVISIBLE__, undefined)
  })

  await test('22 be-plugin: returns name/setup, installs & blocks/rewrites', async () => {
    const { sandbox, plugin } = loadBePlugin(readRel)
    assert.equal(plugin.name, 'biliLiveInvisible')
    plugin.setup()
    const res = await sandbox.fetch('https://data.bilibili.com/log/plugin')
    assert.deepEqual(await res.json(), { code: 0 })
    const ws = new sandbox.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    ws.send(makeDanmakuFrame({ uid: 444, roomid: 1 }, { op: 7 }))
    assert.equal(decodeDanmakuFrame(ws.__sent[0]).json.uid, 0)
  })

  await test('23 be-component: index.ts metadata, byte parity & gates', () => {
    const regBase = 'bilibili-evolved-plugin/registry/lib/components/live/bili-live-invisible'
    const idx = readRel(`${regBase}/index.ts`)
    for (const token of [
      'defineComponentMetadata',
      'liveUrls',
      'componentsTags.live',
      'entry:',
      'reload:',
      'unload:',
    ]) {
      assert.ok(idx.includes(token), `missing ${token}`)
    }
    assert.ok(!/\bdescription\s*:/.test(idx), 'unexpected manual description')
    for (const n of SRC_NAMES) {
      assert.ok(readBuf(`src/${n}.ts`).equals(readBuf(`${regBase}/${n}.ts`)), `mismatch ${n}.ts`)
    }
    const targets = [
      'bili-live-invisible.user.js',
      'bilibili-evolved/live.invisibleView.full.js',
      'bilibili-evolved-plugin/installable/bili-live-invisible.be-plugin.js',
      `${regBase}/index.ts`,
      `${regBase}/interceptor.ts`,
      ...SRC_NAMES.map((n) => `${regBase}/${n}.ts`),
      'README.md',
      'README_EN.md',
      'CHANGELOG.md',
      'docs/CODE-REVIEW.md',
      `${regBase}/index.md`,
      'tests/sandbox.cjs',
      'tests/rewrite.test.cjs',
      'tests/be.test.cjs',
    ]
    for (const rel of targets) {
      const buf = readBuf(rel)
      assert.ok(buf.byteLength < 20480, `${rel} >= 20480 B`)
      assert.ok(!(buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf), `${rel} BOM`)
      assert.ok(!buf.includes(0x0d), `${rel} CRLF`)
      const txt = buf.toString('utf8')
      const hit = BANNED.find((w) => txt.includes(w))
      assert.equal(hit, undefined, `${rel} banned word ${hit}`)
    }
  })

  // 6. Adversarial bug-hunt regressions
  await test('24 loadFeatureCode sandbox: UMD without module/define', async () => {
    const code = readRel('bilibili-evolved/live.invisibleView.full.js')
    const { sandbox, warns, plugin } = runInBeLoadFeatureCodeSandbox(code, { readyState: 'complete' })
    assert.equal(plugin.name, 'live.invisibleView.full')
    const handle = await plugin.setup()
    assert.equal(warns.length, 1)
    const res = await sandbox.fetch('https://data.bilibili.com/log/be-umd')
    assert.deepEqual(await res.json(), { code: 0 })
    const ws = new sandbox.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    ws.send(makeDanmakuFrame({ uid: 321, roomid: 1 }, { op: 7 }))
    assert.equal(decodeDanmakuFrame(ws.__sent[0]).json.uid, 0)
    handle.uninstall()
    assert.equal(sandbox.__BILI_INVISIBLE__, undefined)
  })

  await test('25 loadFeatureCode sandbox: be-plugin & clean uninstall', async () => {
    const code = readRel('bilibili-evolved-plugin/installable/bili-live-invisible.be-plugin.js')
    const { sandbox, plugin } = runInBeLoadFeatureCodeSandbox(code)
    assert.equal(plugin.name, 'biliLiveInvisible')
    const handle = plugin.setup()
    assert.ok(handle && typeof handle.uninstall === 'function')
    const res = await sandbox.fetch('https://data.bilibili.com/log/be-plugin')
    assert.deepEqual(await res.json(), { code: 0 })
    const ws = new sandbox.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    ws.send(makeDanmakuFrame({ uid: 654, roomid: 1 }, { op: 7 }))
    assert.equal(decodeDanmakuFrame(ws.__sent[0]).json.uid, 0)
    handle.uninstall()
    assert.equal(sandbox.__BILI_INVISIBLE__, undefined)
    assert.equal(sandbox.__BILI_INVISIBLE_INSTALLED__, undefined)
    const passthrough = await sandbox.fetch('https://example.org/after-uninstall')
    assert.equal(passthrough.status, 200)
  })

  await test('26 xhr abort race: no load/loadend after abort()', async () => {
    const { sandbox } = loadUserScript()
    const xhr = new sandbox.XMLHttpRequest()
    let loadFired = 0
    let loadEndFired = 0
    xhr.addEventListener('load', () => {
      loadFired += 1
    })
    xhr.addEventListener('loadend', () => {
      loadEndFired += 1
    })
    xhr.open('GET', 'https://data.bilibili.com/log/abort')
    xhr.send()
    xhr.abort()
    await flushXhr(xhr, 8)
    assert.equal(loadFired, 0)
    assert.equal(loadEndFired, 0)
    assert.equal(xhr.readyState, 0)
  })

  await test('27 xhr reuse: blocked then normal does not keep stale response', async () => {
    const { sandbox, seen } = loadUserScript()
    const xhr = new sandbox.XMLHttpRequest()
    xhr.responseType = 'json'
    xhr.open('GET', 'https://data.bilibili.com/log/reuse')
    xhr.send()
    await flushXhr(xhr)
    assert.equal(xhr.status, 200)
    assert.deepEqual({ ...xhr.response }, { code: 0 })
    const normalUrl = 'https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo'
    xhr.open('GET', normalUrl)
    xhr.send()
    assert.ok(seen.some((s) => s.channel === 'xhr-send' && s.url === normalUrl))
    assert.equal(Object.prototype.hasOwnProperty.call(xhr, 'response'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(xhr, 'status'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(xhr, 'getResponseHeader'), false)
    assert.equal(xhr.response, null)
    assert.equal(xhr.status, 0)
    assert.equal(xhr.getResponseHeader('Content-Type'), null)
  })

  await test('28 xhr document responseType fallback: response null, no responseText', async () => {
    const { sandbox } = loadUserScript()
    const xhr = new sandbox.XMLHttpRequest()
    xhr.responseType = 'document'
    xhr.open('GET', 'https://data.bilibili.com/log/doc')
    xhr.send()
    await flushXhr(xhr)
    assert.equal(xhr.status, 200)
    assert.equal(xhr.response, null)
    assert.equal(Object.prototype.hasOwnProperty.call(xhr, 'responseText'), false)
  })

  await test('29 ws prototype.send.call anti-bypass & uninstall restore', () => {
    const { sandbox } = loadUserScript()
    const api = sandbox.__BILI_INVISIBLE__
    const ws = new sandbox.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    const frame = makeDanmakuFrame({ uid: 2026, roomid: 1 }, { op: 7 })
    sandbox.WebSocket.prototype.send.call(ws, frame)
    assert.equal(decodeDanmakuFrame(ws.__sent[0]).json.uid, 0)
    api.uninstall()
    const ws2 = new sandbox.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    const frame2 = makeDanmakuFrame({ uid: 2027, roomid: 1 }, { op: 7 })
    sandbox.WebSocket.prototype.send.call(ws2, frame2)
    assert.deepEqual(ws2.__sent[0], frame2)
  })

  await test('30 reload, stream/locked Request, plain obj & form text guard', async () => {
    const { sandbox, seen, errors } = loadUserScript()
    const api = sandbox.__BILI_INVISIBLE__
    await sandbox.fetch('https://data.bilibili.com/log/before-reload')
    assert.equal(api.getStats().blockedFetch, 1)
    api.reload({ blockHighRisk: true })
    assert.equal(api.getConfig().blockHighRisk, true)
    assert.equal(api.getStats().blockedFetch, 1)
    await sandbox.fetch('https://api.live.bilibili.com/xlive/web-room/v1/heart_beat')
    assert.equal(api.getStats().blockedFetch, 2)
    const plain = { url: 'https://example.org/plain', method: 'POST' }
    await sandbox.fetch(plain)
    assert.equal(seen[seen.length - 1].input, plain)
    api.set('rewriteRoomId', true)
    api.set('maskRoomId', '77777')
    const lockedStream = { locked: true, getReader: () => { throw new Error('no read') } }
    const lockedReq = new sandbox.Request(
      'https://api.live.bilibili.com/room?room_id=1000',
      { method: 'POST', body: lockedStream },
    )
    await sandbox.fetch(lockedReq)
    assert.equal(seen[seen.length - 1].input, lockedReq)
    const readableStream = {
      locked: false,
      getReader() {
        let done = false
        return {
          async read() {
            if (done) return { done: true, value: undefined }
            done = true
            return { done: false, value: new TextEncoder().encode('uid=5&group=g') }
          },
        }
      },
    }
    const streamReq = new sandbox.Request(
      'https://api.live.bilibili.com/stream?room_id=1000',
      { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: readableStream },
    )
    await sandbox.fetch(streamReq)
    assert.ok(seen[seen.length - 1].input.url.includes('room_id=77777'))
    api.set('rewriteRoomAuth', true)
    await sandbox.fetch('https://api.live.bilibili.com/plain-text', {
      method: 'POST',
      body: 'hello world without equals',
    })
    assert.equal(seen[seen.length - 1].init.body, 'hello world without equals')
    assert.equal(errors.length, 0)
  })
}

module.exports = { runBeAndAdversarialTests }
