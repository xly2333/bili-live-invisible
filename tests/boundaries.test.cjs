'use strict'

const assert = require('node:assert/strict')
const { createSandbox, blocked, user, refs, diff, install, plugin, files, read } = require('./fixtures.cjs')
const { makeDanmakuFrame, decodeDanmakuFrame } = require('./sandbox.cjs')

async function run(test) {
  await test('unknown config keys never invoke caller getters or partially apply changes', () => {
    const api = user(createSandbox())
    const input = Object.defineProperty({ enabled: false }, 'unknown', {
      get() { throw Error('must not evaluate') },
    })
    assert.equal(api.setConfig(input), false)
    assert.equal(api.getConfig().enabled, true)
  })

  await test('BE plugin and userscript room scope, including blanc', async () => {
    for (const href of ['https://www.bilibili.com/video/1', 'https://www.bilibili.com/',
      'https://live.bilibili.com/', 'https://live.bilibili.com/blanc/',
      'https://live.bilibili.com.invalid/1', 'http://live.bilibili.com/1',
      'https://live.bilibili.com/42?test', 'https://live.bilibili.com/blanc/1']) {
      for (const kind of ['user', 'umd', 'panel', 'component']) {
        const sb = createSandbox({ href, readyState: 'complete' })
        const p = sb.sandbox
        const keys = Reflect.ownKeys(p)
        const original = refs(p)
        if (kind === 'user') user(sb)
        else await install(sb, kind)
        const active = /\/42\?|\/blanc\/1$/.test(href)
        assert.equal(diff(p, original), active ? 7 : 0)
        if (!active) {
          assert.deepEqual(Reflect.ownKeys(p), keys)
          assert.equal(sb.warns.length, 0)
        }
      }
    }
  })

  await test('BE exports wins over injected AMD and CommonJS globals', async () => {
    for (const kind of ['umd', 'panel']) {
      for (const mode of ['amd', 'commonjs', 'both']) {
        let calls = 0
        const globals = {}
        if (mode !== 'commonjs') globals.define = Object.assign(() => { calls++ }, { amd: true })
        if (mode !== 'amd') globals.module = { exports: {} }
        const sb = createSandbox({ globals })
        const handle = await plugin(sb, kind).setup()
        assert.equal(calls, 0)
        if (globals.module) assert.deepEqual(globals.module.exports, {})
        assert.equal(handle.api, sb.sandbox.__BILI_INVISIBLE__)
        handle.uninstall()
      }
    }
    let amd
    const define = Object.assign((deps, factory) => { amd = factory() }, { amd: true })
    createSandbox({ globals: { define } }).runScript(read(files.umd))
    assert.equal(typeof amd.setup, 'function')
  })

  await test('domain, normalized path, query, hash, suffix and redacted logs', async () => {
    const sb = createSandbox()
    const p = sb.sandbox
    const api = user(sb)
    api.setConfig({ blockHighRisk: true, debug: true })
    const pass = [
      'https://evilhdsLB.com/log/a', 'https://hdslb.com.evil.org/log/a',
      'https://live.bilibili.com/x?q=/msg-report', 'https://api.live.bilibili.com/x#/heart_beat',
      'https://hdslb.com/log/../a', 'https://hdslb.com/log/%2E%2E/a',
      'https://hdslb.com/log/app.js?q=.html', 'https://data.bilibili.com/file.woff2',
      'https://api.live.bilibili.com/xlive/rdata-interface/v1/a?val=report',
    ]
    for (const url of pass) await p.fetch(url)
    assert.deepEqual(sb.seen.map(e => e.url), pass)
    const marker = 'private-sample'
    const url = blocked + '?q=' + marker
    await p.fetch('https://s.hdslb.com/log/a?x=.js')
    await p.fetch(url)
    p.navigator.sendBeacon(url)
    const x = new p.XMLHttpRequest()
    x.open('POST', url, false)
    x.send()
    assert.equal(sb.logs.length, 4)
    assert.equal(sb.logs.some(line => line.includes(marker) || line.includes('://')), false)
    assert.equal(api.getStats().matchedRules['bili-data-log'], 3)
    assert.equal(api.getStats().matchedRules['hdslb-log'], 1)
  })

  await test('config own keys, numeric bounds, immutable snapshots and rules', () => {
    const api = user(createSandbox())
    for (const key of ['unknown', 'constructor', '__proto__', 'toString']) {
      assert.equal(api.set(key, true), false)
    }
    assert.equal(api.setConfig({ enabled: false, extra: true }), false)
    assert.equal(api.setConfig(Object.defineProperty({}, 'extra', { value: true })), false)
    assert.equal(api.getConfig().enabled, true)
    api.reload(Object.create({ enabled: false }))
    assert.equal(api.getConfig().enabled, true)
    for (const value of ['9007199254740992', '1'.repeat(350), '-1', '1e3', ' 1']) {
      assert.equal(api.set('maskRoomId', value), false)
    }
    assert.equal(api.set('maskRoomId', String(Number.MAX_SAFE_INTEGER)), true)
    for (const obj of [api, api.rules, ...api.rules, api.getConfig(),
      api.getStats(), api.getStats().matchedRules]) assert.ok(Object.isFrozen(obj))
    assert.throws(() => { api.rules[0].name = 'changed' }, TypeError)
  })

  await test('URLSearchParams shared across channels remains intact', async () => {
    const sb = createSandbox(), p = sb.sandbox
    user(sb).set('rewriteRoomAuth', true)
    const url = 'https://api.live.bilibili.com/x'
    const params = new URLSearchParams({ uid: '5', group: 'g' })
    const xhr = new p.XMLHttpRequest()
    xhr.open('POST', url)
    xhr.send(params)
    p.navigator.sendBeacon(url, params)
    await p.fetch(url, { method: 'POST', body: params })
    assert.equal(params.get('uid'), '5')
    assert.equal(params.get('group'), 'g')
    for (const sent of [sb.seen[1].body, sb.seen[2].data, sb.seen[3].init.body]) {
      assert.notEqual(sent, params)
      assert.equal(sent.get('uid'), '0')
      assert.equal(sent.get('group'), '')
    }
  })

  await test('WS derived class, static inheritance, unrelated JSON unchanged', () => {
    const sb = createSandbox(), p = sb.sandbox
    const Native = p.WebSocket
    user(sb).setConfig({ rewriteRoomAuth: true, rewriteRoomId: true, maskRoomId: '123' })
    class Derived extends p.WebSocket {}
    const ws = new Derived('wss://broadcastlv.chat.bilibili.com/sub')
    assert.ok(ws instanceof Derived && ws instanceof p.WebSocket && ws instanceof Native)
    assert.equal(Derived.OPEN, Native.OPEN)
    assert.equal(ws.constructor, Derived)
    for (const data of [{ uid: 1, group: 'g' }, { uid: 1, roomid: 2, msg: 'hi' },
      { roomid: 1 }, { uid: 1, protover: 2 }]) {
      const text = JSON.stringify(data)
      ws.send(text)
      assert.equal(ws.__sent.at(-1), text)
    }
    const other = new p.WebSocket('wss://live.bilibili.com/other')
    const msg = JSON.stringify({ uid: 9, roomid: 1 })
    other.send(msg)
    assert.equal(other.__sent[0], msg)
  })

  await test('WS op=7 preserves unrelated numeric and escaped JSON bytes', () => {
    const sb = createSandbox(), p = sb.sandbox
    user(sb)
    const ws = new p.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
    const body = '{"uid":9,"roomid":1,"big":9007199254740993,"overflow":1e400,"text":"\\\"x\\\""}'
    ws.send(makeDanmakuFrame({}, { op: 7, rawBytes: new TextEncoder().encode(body) }))
    const decoded = decodeDanmakuFrame(ws.__sent[0])
    assert.equal(decoded.json.uid, 0)
    assert.equal(decoded.json.big, 9007199254740992)
    assert.equal(decoded.json.overflow, Infinity)
    assert.equal(decoded.text.includes('9007199254740993'), true)
    assert.equal(decoded.text.includes('1e400'), true)
  })
}

module.exports = { run }
