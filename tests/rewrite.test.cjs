'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {
  createSandbox,
  makeDanmakuFrame,
  decodeDanmakuFrame,
} = require('./sandbox.cjs')
const { runBeAndAdversarialTests } = require('./be.test.cjs')

const ROOT = path.resolve(__dirname, '..')
const SRC_NAMES = fs.readdirSync(path.join(ROOT, 'src')).map(name => path.basename(name, '.ts'))

const readRel = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n')
const readBuf = (rel) => fs.readFileSync(path.join(ROOT, rel))

const results = []
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
    console.log(`PASS ${name}`)
  } catch (err) {
    results.push({ name, ok: false, err })
    console.error(`FAIL ${name}: ${err && err.message ? err.message : String(err)}`)
  }
}

function loadUserScript(opts = {}) {
  const sb = createSandbox(opts)
  require('./fixtures.cjs').user(sb)
  return sb
}

async function flushXhr(xhr, ticks = 5) {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise((r) => setTimeout(r, 0))
    if (xhr.readyState === 4) break
  }
}

async function main(beModules) {
  // 1. UserScript analytics rules & high-risk tiering
  await test('01 analytics: block all 7 default rules', async () => {
    const { sandbox } = loadUserScript()
    const urls = [
      'https://data.bilibili.com/log/web',
      'https://data.bilivideo.com/v1/log',
      'https://live-trace.bilibili.com/x/trace',
      'https://api.live.bilibili.com/xlive/open-interface/v2/tracker/conf',
      'https://api.live.bilibili.com/xlive/web-room/v1/index/roomEntryAction',
      'https://rumt-zh.com/collect/api',
      'https://s1.hdslb.com/bfs/static/log/report',
    ]
    for (const u of urls) {
      const res = await sandbox.fetch(u)
      assert.equal(res.status, 200)
      assert.deepEqual(await res.json(), { code: 0 })
    }
    assert.equal(sandbox.__BILI_INVISIBLE__.getStats().blockedFetch, urls.length)
  })

  await test('02 analytics: protocol-relative & relative URLs normalized', async () => {
    const { sandbox } = loadUserScript()
    const r1 = await sandbox.fetch('//data.bilibili.com/log/web')
    const r2 = await sandbox.fetch('/xlive/open-interface/v2/tracker/conf')
    assert.deepEqual(await r1.json(), { code: 0 })
    assert.deepEqual(await r2.json(), { code: 0 })
    assert.equal(sandbox.__BILI_INVISIBLE__.getStats().blockedFetch, 2)
  })

  await test('03 analytics: no false positives on static/danmu/3rd-party', async () => {
    const { sandbox, seen } = loadUserScript()
    await sandbox.fetch('https://hdslb.com/bfs/log/app.js')
    await sandbox.fetch('https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?id=1')
    await sandbox.fetch('https://example.org/ping')
    assert.equal(seen.length, 3)
    assert.equal(sandbox.__BILI_INVISIBLE__.getStats().blockedFetch, 0)
  })

  await test('04 high-risk: allowed by default, blocked after toggle', async () => {
    const { sandbox, seen } = loadUserScript()
    const hrUrls = [
      'https://api.live.bilibili.com/xlive/rdata-interface/v1/x/report',
      'https://api.live.bilibili.com/xlive/web-room/v1/msg-report',
      'https://api.live.bilibili.com/xlive/web-room/v1/heart_beat',
    ]
    for (const u of hrUrls) await sandbox.fetch(u)
    assert.equal(seen.length, 3)
    assert.equal(sandbox.__BILI_INVISIBLE__.set('blockHighRisk', true), true)
    for (const u of hrUrls) {
      const res = await sandbox.fetch(u)
      assert.deepEqual(await res.json(), { code: 0 })
    }
    assert.equal(sandbox.__BILI_INVISIBLE__.getStats().blockedFetch, 3)
  })

  await test('05 high-risk: generic report endpoint not blocked', async () => {
    const { sandbox, seen } = loadUserScript()
    sandbox.__BILI_INVISIBLE__.set('blockHighRisk', true)
    await sandbox.fetch('https://api.live.bilibili.com/xlive/web-room/v1/report')
    assert.equal(seen.length, 1)
  })

  // 2. 16B Danmaku protocol & WebSocket
  await test('06 ws: ArrayBuffer op=7 auth frame anonymized', () => {
    const { sandbox } = loadUserScript()
    const ws = new sandbox.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    const frame = makeDanmakuFrame({ uid: 12345, roomid: 1000 }, { protoVer: 1, op: 7, seq: 9 })
    ws.send(frame.buffer)
    const decoded = decodeDanmakuFrame(ws.__sent[0])
    assert.equal(decoded.headerLen, 16)
    assert.equal(decoded.protoVer, 1)
    assert.equal(decoded.op, 7)
    assert.equal(decoded.seq, 9)
    assert.equal(decoded.json.uid, 0)
    assert.equal(sandbox.__BILI_INVISIBLE__.getStats().rewrittenWsAuth, 1)
  })

  await test('07 ws: Uint8Array with non-zero byteOffset', () => {
    const { sandbox } = loadUserScript()
    const ws = new sandbox.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    const frame = makeDanmakuFrame({ uid: 999, roomid: 1000 }, { op: 7 })
    const backing = new Uint8Array(frame.byteLength + 17)
    backing.fill(0xaa)
    backing.set(frame, 11)
    const view = new Uint8Array(backing.buffer, 11, frame.byteLength)
    ws.send(view)
    const decoded = decodeDanmakuFrame(ws.__sent[0])
    assert.equal(decoded.json.uid, 0)
  })

  await test('08 ws: UTF-8 CJK/emoji packetLen matches exact byte length', () => {
    const { sandbox } = loadUserScript()
    const ws = new sandbox.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    const frame = makeDanmakuFrame({ uid: 77, roomid: 1, msg: '中文弹幕🎉🚀' }, { op: 7 })
    ws.send(frame)
    const decoded = decodeDanmakuFrame(ws.__sent[0])
    const expectedLen = 16 + new TextEncoder().encode(JSON.stringify(decoded.json)).byteLength
    assert.equal(decoded.packetLen, expectedLen)
    assert.equal(decoded.json.uid, 0)
  })

  await test('09 ws: latin binary string rewritten; CJK non-JSON passthrough', () => {
    const { sandbox } = loadUserScript()
    const ws = new sandbox.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    const frame = makeDanmakuFrame({ uid: 55, roomid: 1 }, { op: 7 })
    let latin = ''
    for (let i = 0; i < frame.length; i += 1) latin += String.fromCharCode(frame[i])
    ws.send(latin)
    assert.equal(decodeDanmakuFrame(ws.__sent[0]).json.uid, 0)
    const cjkRaw = '这不是JSON的中文长字符串超过十六字节'
    ws.send(cjkRaw)
    assert.equal(ws.__sent[1], cjkRaw)
  })

  await test('10 ws: compressed frames (protoVer 2 & 3) skipped', () => {
    const { sandbox } = loadUserScript()
    const ws = new sandbox.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    const f2 = makeDanmakuFrame({ uid: 1 }, { protoVer: 2, op: 5 })
    const f3 = makeDanmakuFrame({ uid: 1 }, { protoVer: 3, op: 5 })
    ws.send(f2)
    ws.send(f3)
    assert.deepEqual(ws.__sent[0], f2)
    assert.deepEqual(ws.__sent[1], f3)
    assert.equal(sandbox.__BILI_INVISIBLE__.getStats().skippedCompressedWs, 2)
  })

  await test('11 ws: non-auth op=2 heartbeat skipped', () => {
    const { sandbox } = loadUserScript()
    const ws = new sandbox.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    const hb = makeDanmakuFrame({ uid: 1 }, { protoVer: 1, op: 2 })
    ws.send(hb)
    assert.deepEqual(ws.__sent[0], hb)
    assert.equal(sandbox.__BILI_INVISIBLE__.getStats().skippedNonAuthWs, 1)
  })

  await test('12 ws: Blob passthrough without throw', () => {
    const { sandbox } = loadUserScript()
    const ws = new sandbox.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    const blob = new sandbox.Blob(['raw'], { type: 'application/octet-stream' })
    ws.send(blob)
    assert.equal(ws.__sent[0], blob)
  })

  await test('13 ws: JSON text auth, 3rd-party ws & statics/instanceof', () => {
    const { sandbox } = loadUserScript()
    const ws = new sandbox.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    assert.equal(ws instanceof sandbox.WebSocket, true)
    assert.equal(sandbox.WebSocket.CONNECTING, 0)
    assert.equal(sandbox.WebSocket.OPEN, 1)
    assert.equal(sandbox.WebSocket.CLOSING, 2)
    assert.equal(sandbox.WebSocket.CLOSED, 3)
    ws.send(JSON.stringify({ uid: 88, roomid: 1000 }))
    assert.equal(JSON.parse(ws.__sent[0]).uid, 0)
    const ext = new sandbox.WebSocket('wss://example.org/ws')
    const rawJson = JSON.stringify({ uid: 88, roomid: 1000 })
    ext.send(rawJson)
    assert.equal(ext.__sent[0], rawJson)
  })

  // 3. HTTP rewrite, fetch/Request/XHR/beacon
  await test('14 http: default passthrough without rebuilding Request', async () => {
    const { sandbox, seen } = loadUserScript()
    const req = new sandbox.Request('https://api.live.bilibili.com/x/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid: 1, group: 'live' }),
    })
    await sandbox.fetch(req)
    assert.equal(seen[0].input, req)
  })

  await test('15 http: rewriteRoomAuth on JSON/form/URLSearchParams/FormData/Request', async () => {
    const { sandbox, seen } = loadUserScript()
    const api = sandbox.__BILI_INVISIBLE__
    api.set('rewriteRoomAuth', true)
    await sandbox.fetch('https://api.live.bilibili.com/a', {
      method: 'POST',
      body: JSON.stringify({ uid: 9, group: 'g1' }),
    })
    assert.deepEqual(JSON.parse(seen[0].init.body), { uid: 0, group: '' })
    await sandbox.fetch('https://api.live.bilibili.com/b', {
      method: 'POST',
      body: 'uid=9&group=g1',
    })
    assert.equal(seen[1].init.body, 'uid=0&group=')
    const usp = new URLSearchParams('uid=9&group=g1')
    await sandbox.fetch('https://api.live.bilibili.com/c', { method: 'POST', body: usp })
    assert.equal(usp.toString(), 'uid=9&group=g1')
    assert.equal(seen[2].init.body.toString(), 'uid=0&group=')
    const fd = new FormData()
    fd.set('uid', '9')
    fd.set('group', 'g1')
    await sandbox.fetch('https://api.live.bilibili.com/d', { method: 'POST', body: fd })
    assert.equal(fd.get('uid'), '9')
    assert.equal(fd.get('group'), 'g1')
    assert.equal(seen[3].init.body.get('uid'), '0')
    assert.equal(seen[3].init.body.get('group'), '')
    const reqJson = new sandbox.Request('https://api.live.bilibili.com/e', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid: 9, group: 'g1' }),
    })
    await sandbox.fetch(reqJson)
    assert.deepEqual(await new Request(seen[4].input, seen[4].init).json(), { uid: 0, group: '' })
    const reqForm = new sandbox.Request('https://api.live.bilibili.com/f', {
      method: 'POST',
      headers: { 'CONTENT-TYPE': 'application/x-www-form-urlencoded' },
      body: 'uid=9&group=g1',
    })
    await sandbox.fetch(reqForm)
    assert.equal(await new Request(seen[5].input, seen[5].init).text(), 'uid=0&group=')
  })

  await test('16 http: Request preserves signal/keepalive, init.body override & binary fallback', async () => {
    const { sandbox, seen } = loadUserScript()
    sandbox.__BILI_INVISIBLE__.set('rewriteRoomAuth', true)
    const controller = new AbortController()
    const req = new sandbox.Request('https://api.live.bilibili.com/g', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid: 1, group: 'g' }),
      signal: controller.signal,
      keepalive: true,
    })
    await sandbox.fetch(req)
    const sent = new Request(seen[0].input, seen[0].init)
    assert.equal(sent.keepalive, true)
    assert.equal(sent.signal.aborted, false)
    await sandbox.fetch(req, { body: JSON.stringify({ uid: 2, group: 'g2' }) })
    assert.deepEqual(JSON.parse(seen[1].init.body), { uid: 0, group: '' })
    const binReq = new sandbox.Request('https://api.live.bilibili.com/h', {
      method: 'POST',
      body: new Uint8Array([1, 2, 3]),
    })
    await sandbox.fetch(binReq)
    assert.equal(seen[2].input, binReq)
    controller.abort()
    assert.equal(sent.signal.aborted, true)
  })

  await test('17 http: rewriteRoomId + maskRoomId for bili only', async () => {
    const { sandbox, seen } = loadUserScript()
    const api = sandbox.__BILI_INVISIBLE__
    api.set('rewriteRoomId', true)
    api.set('maskRoomId', '99999')
    await sandbox.fetch('https://api.live.bilibili.com/room?room_id=1000', {
      method: 'POST',
      body: JSON.stringify({ room_id: 1000, roomid: '1000' }),
    })
    assert.ok(seen[0].url.includes('room_id=99999'))
    assert.deepEqual(JSON.parse(seen[0].init.body), { room_id: 99999, roomid: '99999' })
    await sandbox.fetch('https://example.org/room?room_id=1000', {
      method: 'POST',
      body: JSON.stringify({ room_id: 1000 }),
    })
    assert.equal(seen[1].url, 'https://example.org/room?room_id=1000')
    assert.equal(seen[1].init.body, '{"room_id":1000}')
  })

  await test('18 xhr: blocked lifecycle 2->3->4, no double events, 5 responseTypes', async () => {
    const { sandbox } = loadUserScript()
    const types = ['', 'text', 'json', 'arraybuffer', 'blob']
    for (const rt of types) {
      const xhr = new sandbox.XMLHttpRequest()
      xhr.responseType = rt
      const states = []
      let loadCount = 0
      xhr.addEventListener('readystatechange', () => states.push(xhr.readyState))
      xhr.addEventListener('load', () => {
        loadCount += 1
      })
      xhr.open('GET', 'https://data.bilibili.com/log/xhr')
      xhr.send()
      await flushXhr(xhr)
      assert.deepEqual(states, [1, 2, 3, 4])
      assert.equal(xhr.status, 200)
      assert.equal(xhr.getResponseHeader('Content-Type'), 'application/json; charset=utf-8')
      assert.equal(xhr.responseURL, 'https://data.bilibili.com/log/xhr')
      assert.equal(loadCount, 1)
      if (rt === 'json') {
        assert.equal(xhr.response && xhr.response.code, 0)
        assert.deepEqual({ ...xhr.response }, { code: 0 })
      }
      if (rt === 'arraybuffer') assert.equal(new TextDecoder().decode(xhr.response), '{"code":0}')
      if (rt === 'blob') assert.equal(xhr.response instanceof sandbox.Blob, true)
    }
    assert.equal(sandbox.__BILI_INVISIBLE__.getStats().blockedXhr, 5)
  })

  await test('19 beacon: blocked returns true & increments stat; normal passes', () => {
    const { sandbox, seen } = loadUserScript()
    assert.equal(sandbox.navigator.sendBeacon('https://data.bilibili.com/log/b', 'x'), true)
    assert.equal(sandbox.__BILI_INVISIBLE__.getStats().blockedBeacon, 1)
    assert.equal(sandbox.navigator.sendBeacon('https://example.org/b', 'x'), true)
    assert.equal(seen.length, 1)
  })

  // 4. Public API, validation & uninstall
  await test('20 api: surface, earlyMark, strict set() validation & uninstall()', () => {
    const ctx = createSandbox()
    const { sandbox } = ctx
    const origFetch = sandbox.fetch
    const origBeacon = sandbox.navigator.sendBeacon
    const origWs = sandbox.WebSocket
    const origOpen = sandbox.XMLHttpRequest.prototype.open
    require('./fixtures.cjs').user(ctx)
    assert.equal(sandbox.__BILI_INVISIBLE_EARLY__, true)
    const api = sandbox.__BILI_INVISIBLE__
    assert.equal(api.version, '3.0.2')
    for (const k of ['getConfig', 'set', 'getStats', 'rules', 'reload', 'uninstall']) {
      assert.ok(k in api)
    }
    assert.equal(api.set('blockAnalytics', 'yes'), false)
    assert.equal(api.set('maskRoomId', 'abc'), false)
    assert.equal(api.getConfig().blockAnalytics, true)
    assert.equal(api.set('maskRoomId', '12345'), true)
    assert.equal(api.getConfig().maskRoomId, '12345')
    assert.notEqual(sandbox.fetch, origFetch)
    assert.notEqual(sandbox.navigator.sendBeacon, origBeacon)
    assert.notEqual(sandbox.WebSocket, origWs)
    assert.notEqual(sandbox.XMLHttpRequest.prototype.open, origOpen)
    const ws = new sandbox.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    api.uninstall()
    assert.equal(sandbox.__BILI_INVISIBLE__, undefined)
    assert.equal(sandbox.fetch, origFetch)
    assert.equal(sandbox.navigator.sendBeacon, origBeacon)
    assert.equal(sandbox.WebSocket, origWs)
    assert.equal(sandbox.XMLHttpRequest.prototype.open, origOpen)
    const frame = makeDanmakuFrame({ uid: 777, roomid: 1 }, { op: 7 })
    ws.send(frame)
    assert.deepEqual(ws.__sent[0], frame)
  })

  await runBeAndAdversarialTests({
    test,
    readRel,
    readBuf,
    flushXhr,
    loadUserScript,
    makeDanmakuFrame,
    decodeDanmakuFrame,
    SRC_NAMES,
  })

  for (const suite of ['network', 'coexist', 'fetch-native', 'xhr-reentrant', 'boundaries',
    'transport', 'lifecycle', 'privacy', 'live-room', 'build-contract']) {
    await require('./' + suite + '.test.cjs').run(test)
  }

  await runContracts(beModules)
  const passed = results.filter((r) => r.ok).length
  const failed = results.length - passed
  console.log(`\nSummary: ${passed} passed, ${failed} failed, ${results.length} total`)
  if (failed > 0) process.exit(1)
}

async function runContracts(modules, report = console.log) {
  const contract = require('./be-contract.test.cjs')
  if (modules) return contract.run(test, modules)
  await contract.run(name => report('SKIP ' + name + ' (BE 2.12.0 modules not supplied, run npm run test:be)'))
}

module.exports = { main, runContracts }
if (require.main === module) main(process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) : null).catch((err) => {
  console.error(err)
  process.exit(1)
})
