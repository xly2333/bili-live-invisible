'use strict'

const assert = require('node:assert/strict')
const { createSandbox, install, room, rewrite, tick } = require('./fixtures.cjs')
const { makeDanmakuFrame, decodeDanmakuFrame } = require('./sandbox.cjs')
const { withServer } = require('./network.test.cjs')

const live = 'https://live.bilibili.com/22014628'
const apiHost = 'https://api.live.bilibili.com'
const index = apiHost + '/xlive/web-room/v1/index/'
const entry = index + 'roomEntryAction'
const region = 'wss://zj-cn-live-comet.chat.bilibili.com/sub'
const classic = 'wss://broadcastlv.chat.bilibili.com/sub'

// Only the field names follow the capture. Use empty fields and synthetic numbers.
function auth(uid) {
  const fields = { platform: 'web', protover: 3, queue_uuid: 0, roomid: 22014628,
    scene: 1, support_ack: true, type: 2, uid }
  for (const parts of [['bu', 'vid'], ['k', 'ey']]) fields[parts.join('')] = ''
  return JSON.stringify(fields).replace('"queue_uuid":0', '"queue_uuid": 9007199254740993')
}

function frame(text) {
  return makeDanmakuFrame(null, { protoVer: 1, op: 7, seq: 19, rawBytes: Buffer.from(text) })
}

function checkAuth(ws, raw, expected) {
  const input = frame(raw)
  ws.send(input)
  const sent = ws.__sent.at(-1)
  assert.equal(decodeDanmakuFrame(sent).json.uid, 0)
  assert.ok(Buffer.from(sent).equals(frame(expected)), 'unexpected frame bytes')
  assert.ok(Buffer.from(input).equals(frame(raw)), 'mutated caller buffer')
  ws.send(raw)
  assert.ok(ws.__sent.at(-1) === expected, 'unexpected JSON text')
}

async function postAll(sb, url, blocked) {
  const p = sb.sandbox, start = sb.seen.length
  const body = JSON.stringify({ room_id: 22014628, platform: 'pc' })
  const res = await p.fetch(url, { method: 'POST', body })
  const xhr = new p.XMLHttpRequest()
  xhr.open('POST', url)
  xhr.send(body)
  assert.equal(p.navigator.sendBeacon(url, body), true)
  if (blocked) await tick()
  const sent = sb.seen.slice(start).filter(hit => hit.channel !== 'xhr-open')
  if (blocked) {
    assert.equal(sent.length, 0)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), '{"code":0}')
    assert.equal(xhr.readyState, 4)
    assert.equal(xhr.status, 200)
    assert.equal(xhr.responseText, '{"code":0}')
  } else {
    assert.deepEqual(sent.map(hit => hit.channel), ['fetch', 'xhr-send', 'beacon'])
    for (const hit of sent) {
      assert.equal(hit.url, url)
      assert.equal(hit.body ?? hit.data ?? hit.init.body, body)
    }
  }
}

async function loopback(kind) {
  const hits = []
  await withServer((req, res) => {
    const chunks = []
    req.on('data', part => chunks.push(part))
    req.on('end', () => {
      hits.push([req.method, req.url, Buffer.concat(chunks)])
      res.writeHead(204).end()
    })
  }, async origin => {
    const sb = createSandbox({ href: live, fetch }), p = sb.sandbox
    // Route only the local listener through the API hostname check.
    p.URL = class extends URL {
      get hostname() { return this.origin === origin ? 'api.live.bilibili.com' : super.hostname }
    }
    const { api } = await install(sb, kind)
    const path = new URL(entry).pathname + '?test=1'
    const post = (route, body, type = 'application/json') => p.fetch(new Request(origin + route, {
      method: 'POST', headers: { 'Content-Type': type }, body,
    }))
    const report = JSON.stringify({ room_id: 22014628, platform: 'pc' })
    assert.equal(await (await post(path, report)).text(), '{"code":0}')
    assert.equal(hits.length, 0)
    for (const setting of ['enabled', 'blockAnalytics']) {
      assert.ok(api.set(setting, false))
      assert.equal((await post(path, report)).status, 204)
      assert.deepEqual(hits.splice(0), [['POST', path, Buffer.from(report)]])
      assert.ok(api.set(setting, true))
    }
    rewrite(api)
    const json = '\uFEFF {"r\\u006fom_id":12,"room_id":34,"big":9007199254740993} '
    await post('/room', json)
    await post('/form', '\uFEFFroom_id=12', 'application/x-www-form-urlencoded')
    assert.deepEqual(hits, [
      ['POST', '/room', Buffer.from(json.replace(':12', ':34'))],
      ['POST', '/form', Buffer.from('room_id=34')],
    ])
  })
}

async function run(test) {
  for (const kind of ['user', 'umd', 'panel', 'component']) {
    await test('live room ten-field binary and text / ' + kind, async () => {
      const sb = createSandbox({ href: live }), { api } = await install(sb, kind)
      const urls = [region, 'ws://tx-sh-live-comet.chat.bilibili.com/sub?test=1',
        classic, 'wss://broadcast.chat.bilibili.com/sub']
      assert.equal(Object.keys(JSON.parse(auth(123))).length, 10)
      for (const url of urls) checkAuth(new sb.sandbox.WebSocket(url), auth(123), auth(0))
      assert.equal(api.getStats().rewrittenWsAuth, 2 * urls.length)
      const ws = new sb.sandbox.WebSocket(region)
      checkAuth(ws, '\uFEFF' + auth(123), '\uFEFF' + auth(0))
      for (const option of ['anonymizeWsAuth', 'enabled']) {
        assert.ok(api.set(option, false))
        const raw = auth(123), packet = frame(raw)
        ws.send(packet)
        ws.send(raw)
        assert.ok(ws.__sent.at(-2) === packet && ws.__sent.at(-1) === raw)
        assert.ok(api.set(option, true))
      }
      assert.equal(api.getStats().rewrittenWsAuth, 2 * urls.length + 2)
    })

    await test('live room unrelated sockets and text / ' + kind, async () => {
      const sb = createSandbox({ href: live }), { api } = await install(sb, kind)
      const raw = auth(123), input = frame(raw)
      for (const url of ['wss://cn-hnld-ccc-live-tracker-01.chat.bilibili.com/',
        'wss://evilchat.bilibili.com/sub', 'wss://chat.bilibili.com.evil.com/sub',
        'wss://x.y.chat.bilibili.com/sub', 'wss://chat.bilibili.com/sub',
        region + '/', region.replace('wss:', 'https:')]) {
        const ws = new sb.sandbox.WebSocket(url)
        ws.send(input)
        ws.send(raw)
        assert.ok(ws.__sent[0] === input && ws.__sent[1] === raw)
      }
      const ws = new sb.sandbox.WebSocket(region)
      const extra = raw.replace('{', '{"msg":"other",')
      for (const other of [extra, raw.slice(0, -1), '\v' + raw, frame(raw).slice(0, -1)]) {
        ws.send(other)
        assert.ok(ws.__sent.at(-1) === other)
      }
      assert.equal(api.getStats().rewrittenWsAuth, 0)
    })

    await test('live room native Request loopback / ' + kind, () => loopback(kind))

    await test('live room entry defaults and switches / ' + kind, async () => {
      const sb = createSandbox({ href: live }), { api } = await install(sb, kind)
      await postAll(sb, entry, true)
      await postAll(sb, entry + '?test=1', true)
      await postAll(sb, entry.toLowerCase() + '/child', true)
      assert.equal(api.rules.find(rule => rule.name === 'room-entry-action').tier, 'analytics')
      for (const option of ['blockAnalytics', 'enabled']) {
        assert.ok(api.set(option, false))
        await postAll(sb, entry, false)
        assert.ok(api.set(option, true))
      }
      const stats = api.getStats()
      assert.deepEqual([stats.blockedFetch, stats.blockedXhr, stats.blockedBeacon], [3, 3, 3])
      assert.equal(stats.matchedRules['room-entry-action'], 9)
    })

    await test('live room playback and entry boundaries / ' + kind, async () => {
      const sb = createSandbox({ href: live }), { api } = await install(sb, kind)
      const urls = [index + 'getInfoByUser', index + 'getDanmuInfo', apiHost + '/xlive/web-room/v1/dM/gethistory',
        apiHost + '/xlive/web-room/v1/giftPanel/giftConfig', apiHost + '/xlive/web-room/v2/index/getRoomPlayInfo',
        entry + 'Extra', entry + '/asset.js', entry.replace('api.live.', 'live.'),
        entry.replace('.com/', '.com.example.org/'), index + 'other?next=roomEntryAction']
      for (const url of urls) await sb.sandbox.fetch(url)
      assert.deepEqual(sb.seen.map(hit => hit.url), urls)
      assert.equal(api.getStats().blockedFetch, 0)
    })

    await test('live room escaped and repeated JSON values / ' + kind, async () => {
      const sb = createSandbox({ href: live }), { api } = await install(sb, kind)
      const ws = new sb.sandbox.WebSocket(classic)
      checkAuth(ws, '{"\\u0075id":123,"roomid":1}', '{"\\u0075id":0,"roomid":1}')
      checkAuth(ws, '{"uid":7,"\\u0075id":0,"roomid":1}', '{"uid":0,"\\u0075id":0,"roomid":1}')
      rewrite(api)
      api.set('rewriteRoomAuth', true)
      for (const [body, expected] of [
        ['{"r\\u006fom_id":12}', '{"r\\u006fom_id":34}'],
        ['{"room_id":12,"room_id":34}', '{"room_id":34,"room_id":34}'],
        ['{"room_id":12,"room_id":56}', '{"room_id":34,"room_id":34}'],
        [' {"roomid":"12", "\\u0072oomid":56, "big":9007199254740993} ',
          ' {"roomid":"34", "\\u0072oomid":34, "big":9007199254740993} '],
        ['[{"uid":5},{"group":"g","group":"","uid":9,"uid":0},{"nested":{"room_id":12}}]',
          '[{"uid":5},{"group":"","group":"","uid":0,"uid":0},{"nested":{"room_id":12}}]'],
        ['{"room_id":[1,{"x":"}"}],"room_id":12}', '{"room_id":"34","room_id":34}'],
      ]) {
        await sb.sandbox.fetch(room, { method: 'POST', body })
        const sent = sb.seen.at(-1).init.body
        assert.doesNotThrow(() => JSON.parse(sent))
        assert.equal(sent, expected)
      }
    })
  }
}

module.exports = { run }
