'use strict'

const assert = require('node:assert/strict')
const { stripTypeScriptTypes } = require('node:module')
const vm = require('node:vm')
const { createSandbox, read, room, user, rewrite, install } = require('./fixtures.cjs')

async function run(test) {
  for (const order of ['masked first', 'original first']) {
    await test('R09 five duplicate forms / ' + order, async () => {
      const sb = createSandbox(), p = sb.sandbox, api = user(sb)
      rewrite(api)
      api.set('rewriteRoomAuth', true)
      const parts = ['room_id=34&roomid=34&uid=0&group=', 'room_id=12&roomid=12&uid=9&group=g']
      if (order === 'original first') parts.reverse()
      const body = parts.join('&') + '&x=a&x=b'
      const check = data => {
        const params = new URLSearchParams(data)
        for (const [key, value] of Object.entries({ room_id: '34', roomid: '34', uid: '0', group: '' })) {
          assert.deepEqual(params.getAll(key), [value])
        }
        assert.deepEqual(params.getAll('x'), ['a', 'b'])
      }
      const url = room.split('?')[0] + '?' + body
      await p.fetch(url)
      check(new URL(sb.seen.at(-1).url).searchParams)
      const form = new FormData(), params = new URLSearchParams(body)
      params.forEach((value, key) => form.append(key, value))
      for (const data of [body, params, form]) {
        await p.fetch(url, { method: 'POST', body: data })
        check(sb.seen.at(-1).init.body)
        p.navigator.sendBeacon(url, data)
        check(sb.seen.at(-1).data)
        const x = new p.XMLHttpRequest()
        x.open('POST', url)
        x.send(data)
        check(sb.seen.at(-1).body)
        check(new URL(sb.seen.at(-1).url).searchParams)
      }
      await p.fetch(new Request(url, { method: 'POST', body: params }))
      const { input, init } = sb.seen.at(-1)
      check(await new Request(input, init).text())
      assert.equal(params.toString(), body)
      assert.equal(new URLSearchParams(form).toString(), body)
    })
  }

  await test('R09 leading flags and empty form fields cannot hide duplicate values', async () => {
    const sb = createSandbox(), p = sb.sandbox
    rewrite(user(sb))
    for (const prefix of ['flag&', '&', '=x&', 'a+b&', 'a b&', 'a b=x&']) {
      const body = prefix + 'room_id=34&room_id=12'
      const init = { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } }
      await p.fetch(room, init)
      await p.fetch(new Request(room, init))
      for (const sent of sb.seen.slice(-2)) {
        const params = new URLSearchParams(await new Request(sent.input, sent.init).text())
        assert.deepEqual(params.getAll('room_id'), ['34'])
      }
    }
  })

  for (const kind of ['user', 'umd', 'panel', 'component']) {
    await test('P1-03/04 JSON and space-prefixed fields across four channels / ' + kind, async () => {
      const sb = createSandbox(), p = sb.sandbox
      const handle = await install(sb, kind)
      rewrite(handle.api)
      async function send(body, type, check, beacon = true) {
        const init = { method: 'POST', body, headers: type ? { 'content-type': type } : {} }
        await p.fetch(room, init)
        check(sb.seen.at(-1).init.body)
        const req = new Request(room, init)
        await p.fetch(req)
        const last = sb.seen.at(-1)
        check(await new Request(last.input, last.init).text())
        const xhr = new p.XMLHttpRequest()
        xhr.open('POST', room)
        if (type) xhr.setRequestHeader('Content-Type', type)
        xhr.send(body)
        check(sb.seen.at(-1).body)
        if (beacon) {
          p.navigator.sendBeacon(room, body)
          check(sb.seen.at(-1).data)
        }
      }
      for (const body of [
        '  {"link": "https://example.org/?a=b&room_id=12"}  ',
        '{"text":"a=b&room_id=12&more=x"}',
        '{"room_id":34, "text":"x=y&room_id=12"}',
        '[ {"query":"x=y&room_id=12"}, {"nested":{"room_id":12}} ]',
      ]) {
        for (const type of [undefined, 'application/json', 'application/problem+json; charset=UTF-8', 'text/x-data']) {
          await send(body, type, value => {
            assert.equal(value, body)
            assert.deepEqual(JSON.parse(value), JSON.parse(body))
          })
        }
      }
      for (const type of ['application/json', 'application/ld+json']) {
        await send('room_id=12', type, value => assert.equal(value, 'room_id=12'), false)
        await send('{"room_id":12}', type, value => assert.equal(JSON.parse(value).room_id, 34))
        await send('{"r\\u006fom_id":12,"room_id":34}', type,
          value => assert.equal(value, '{"r\\u006fom_id":34,"room_id":34}'))
      }
      for (const prefix of ['field name', 'field name=x', '?field name=x', 'a+b', 'a%20b']) {
        for (const type of [undefined, 'application/x-www-form-urlencoded; charset=UTF-8']) {
          const body = prefix + '&room_id=34&room_id=12&x=1&x=2'
          await send(body, type, value => {
            const params = new URLSearchParams(value)
            assert.deepEqual(params.getAll('room_id'), ['34'])
            assert.deepEqual(params.getAll('x'), ['1', '2'])
            assert.deepEqual([...params][0], [...new URLSearchParams(body)][0])
          })
        }
      }
      const plain = 'see https://example.org/?x=y&room_id=12'
      await send(plain, undefined, value => assert.equal(value, plain))
      const precise = ' { "room_id":12, "big":9007199254740993, "overflow":1e400, "nested":{"n":9007199254740993}, "text":"\\\"x\\\"" } '
      const preciseNext = ' { "room_id":34, "big":9007199254740993, "overflow":1e400, "nested":{"n":9007199254740993}, "text":"\\\"x\\\"" } '
      for (const type of [undefined, 'application/json', 'application/problem+json', 'application/x-www-form-urlencoded']) {
        await send(precise, type, value => assert.equal(value, preciseNext))
      }
      handle.uninstall()
    })
  }

  await test('R09 multipart file survives duplicate text masking', async () => {
    const sb = createSandbox(), p = sb.sandbox
    rewrite(user(sb))
    const form = new FormData()
    form.append('roomid', '34')
    form.append('roomid', new Blob(['binary']), 'file.bin')
    form.append('roomid', '12')
    await p.fetch(room, { method: 'POST', body: form })
    const fields = sb.seen[0].init.body.getAll('roomid')
    assert.equal(fields.length, 2)
    assert.equal(fields[0], '34')
    assert.equal(await fields[1].text(), 'binary')
    assert.equal(form.getAll('roomid').length, 3)
  })

  await test('R14 exact report segment, assets and protocol isolation', async () => {
    const sb = createSandbox(), p = sb.sandbox, api = user(sb)
    rewrite(api)
    api.set('blockHighRisk', true)
    const prefix = 'https://api.live.bilibili.com/xlive/rdata-interface/v1/x/'
    for (const suffix of ['unreported', 'reporting-docs', 'report/app.mjs', 'report/file.map']) {
      await p.fetch(prefix + suffix)
      assert.equal(sb.seen.at(-1).url, prefix + suffix)
    }
    await p.fetch(prefix + 'report')
    assert.equal(api.getStats().blockedFetch, 1)
    for (const protocol of ['ws:', 'wss:', 'ftp:']) {
      const url = room.replace('https:', protocol)
      const body = 'room_id=12'
      await p.fetch(url, { method: 'POST', body })
      p.navigator.sendBeacon(url, body)
      const x = new p.XMLHttpRequest()
      x.open('POST', url)
      x.send(body)
      for (const hit of sb.seen.slice(-4)) {
        assert.equal(hit.url, url)
        if (hit.channel !== 'xhr-open') assert.equal(hit.body ?? hit.data ?? hit.init.body, body)
      }
    }
  })

  await test('R15 invalid UTF-8 and non-danmaku frames retain identity', () => {
    const sb = createSandbox(), p = sb.sandbox, api = user(sb)
    const payload = { uid: 5, roomid: 9, msg: 'x' }
    const frame = sb.makeDanmakuFrame(payload)
    const broken = frame.slice()
    broken[broken.lastIndexOf(120)] = 255
    const target = 'broadcastlv.chat.bilibili.com/sub'
    for (const url of ['https://' + target, 'wss://' + target + '2', 'wss://live.bilibili.com/sub']) {
      const ws = new p.WebSocket(url)
      ws.send(frame)
      assert.equal(ws.__sent[0], frame)
    }
    const ws = new p.WebSocket('ws://' + target)
    ws.send(broken)
    assert.equal(ws.__sent[0], broken)
    assert.equal(api.getStats().rewrittenWsAuth, 0)
    ws.send(frame)
    assert.equal(api.getStats().rewrittenWsAuth, 1)
  })

  await test('R16 normalizeConfig reads own data only', () => {
    const source = stripTypeScriptTypes(read('src/config.ts'), { mode: 'transform' })
    const normalize = vm.runInNewContext(source.replace(/^export /gm, '') + '\nnormalizeConfig')
    let reads = 0
    const input = Object.create({ enabled: false })
    Object.defineProperty(input, 'debug', { value: true })
    Object.defineProperty(input, 'maskRoomId', { get() { reads++; return '42' } })
    const result = normalize(input)
    assert.equal(reads, 0)
    assert.equal(result.enabled, true)
    assert.equal(result.debug, true)
    assert.equal(result.maskRoomId, '')
  })
}
module.exports = { run }
