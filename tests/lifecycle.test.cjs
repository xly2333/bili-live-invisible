'use strict'

const assert = require('node:assert/strict')
const { createSandbox, user, room, blocked, tick, rewrite, refs, diff, component, plugin, install } =
  require('./fixtures.cjs')
const { withServer } = require('./network.test.cjs')
const kinds = ['user', 'umd', 'panel', 'component']
const shared = Symbol.for('bili-live-invisible.controller.v3')
const outside = 'https://live.bilibili.com/p/x'
const sends = sb => sb.seen.filter(e => e.channel === 'xhr-send')

async function run(test) {
  await test('R05 duplicate send after toggles and failed reopen', async () => {
    for (const setting of ['enabled', 'blockAnalytics']) {
      const sb = createSandbox(), api = user(sb)
      const x = new sb.sandbox.XMLHttpRequest()
      x.open('GET', blocked)
      assert.throws(() => x.open('BAD METHOD', room), { name: 'SyntaxError' })
      x.send()
      api.set(setting, false)
      assert.throws(() => x.send(), { name: 'InvalidStateError' })
      assert.throws(() => x.open('BAD METHOD', room), { name: 'SyntaxError' })
      await tick()
      assert.equal(x.status, 200)
      assert.throws(() => x.send(), { name: 'InvalidStateError' })
      assert.equal(sends(sb).length, 0)
      x.open('POST', room)
      x.send()
      assert.equal(sends(sb).length, 1)
    }
  })

  await test('R05 waiting and HEADERS_RECEIVED abort vs native model', async () => {
    for (const at of ['native', 'waiting', 'headers']) {
      const sb = createSandbox()
      if (at !== 'native') user(sb)
      const x = new sb.sandbox.XMLHttpRequest(), trace = []
      for (const name of ['readystatechange', 'abort', 'load', 'loadend']) {
        x.addEventListener(name, () => {
          if (name === 'readystatechange') trace.push(x.readyState)
          else trace.push([name, x.readyState, x.status])
          if (x.readyState === 2) x.abort()
        })
      }
      x.open('GET', blocked)
      x.abort()
      assert.equal(x.readyState, 1)
      x.send()
      if (at !== 'headers') x.abort()
      await tick()
      assert.deepEqual(trace, [1, ...(at === 'headers' ? [2] : []), 4, ['abort', 4, 0], ['loadend', 4, 0]])
      assert.equal(x.readyState, 0)
      assert.throws(() => x.send(), { name: 'InvalidStateError' })
      x.open('POST', room)
      x.send()
      assert.equal(sends(sb).at(-1).url, room)
    }
  })

  await test('R06 coherent open snapshot including final release', () => {
    for (const mode of ['change', 'enable', 'disable', 'uninstall']) {
      const sb = createSandbox(), api = user(sb), x = new sb.sandbox.XMLHttpRequest()
      if (mode !== 'enable') rewrite(api)
      x.open('POST', room)
      if (mode === 'uninstall') api.uninstall()
      else if (mode === 'disable') api.set('enabled', false)
      else api.setConfig({ rewriteRoomId: true, maskRoomId: '56' })
      x.send('room_id=12')
      const expected = mode === 'enable' ? '12' : '34'
      assert.equal(sends(sb)[0].url, room.replace('12', expected))
      assert.equal(sends(sb)[0].body, 'room_id=' + expected)
      assert.equal(Object.hasOwn(x, 'send'), false)
      assert.equal(Object.hasOwn(x, 'open'), false)
    }
    const sb = createSandbox(), api = user(sb), x = new sb.sandbox.XMLHttpRequest()
    rewrite(api)
    x.open('GET', room)
    api.uninstall()
    x.open('POST', room)
    x.send('room_id=12')
    assert.equal(sends(sb)[0].body, 'room_id=12')
  })

  for (const kind of kinds) {
    await test('P1-02 ' + kind + ' OPENED snapshot at loopback', async () => {
      const hits = []
      await withServer((req, res) => {
        let data = ''
        req.on('data', chunk => { data += chunk })
        req.on('end', () => {
          hits.push([req.url, data])
          res.writeHead(204).end()
        })
      }, async origin => {
        for (const mode of ['normal', 'off', 'leave', 'release', 'leave-release', 'inside-release',
          'inside-leave', 'prevent', 'inside-off', 'inside-send', 'inside-reopen', 'rollback']) {
          const sb = createSandbox(), p = sb.sandbox
          const proto = p.XMLHttpRequest.prototype, send = proto.send
          const tasks = []
          proto.send = function (body) {
            send.call(this, body)
            const url = new URL(sends(sb).at(-1).url)
            tasks.push(fetch(origin + url.pathname + url.search, { method: 'POST', body }))
          }
          const handle = await install(sb, kind)
          rewrite(handle.api)
          const x = new p.XMLHttpRequest()
          x.addEventListener('readystatechange', () => {
            if (mode === 'inside-release') handle.uninstall()
            if (mode === 'inside-leave') p.location.href = outside
            if (mode === 'inside-off') handle.api.set('enabled', false)
            if (mode === 'inside-send') x.send('room_id=12')
            if (mode === 'inside-reopen') {
              handle.api.set('maskRoomId', '56')
              x.open('POST', room)
            }
          }, { once: true })
          x.open('POST', room)
          if (mode === 'rollback') {
            handle.api.set('maskRoomId', '56')
            assert.throws(() => x.open('BAD METHOD', room), { name: 'SyntaxError' })
          }
          if (mode === 'off') handle.api.set('enabled', false)
          if (mode.startsWith('leave')) p.location.href = outside
          if (mode === 'prevent') Object.preventExtensions(x)
          if (['release', 'leave-release', 'prevent', 'rollback'].includes(mode)) handle.uninstall()
          if (mode !== 'inside-send') x.send('room_id=12')
          await Promise.all(tasks)
          const pair = 'room_id=' + (mode === 'inside-reopen' ? '56' : '34')
          assert.deepEqual(hits.splice(0), [['/room?' + pair, pair]], mode)
          if (mode.includes('leave')) {
            x.open('POST', room)
            x.send('room_id=12')
            await Promise.all(tasks)
            assert.deepEqual(hits.splice(0), [['/room?room_id=12', 'room_id=12']])
          }
          handle.uninstall()
        }
      })
    })
  }

  await test('R06 WebIDL async and late responseType', async () => {
    const sb = createSandbox(), api = user(sb)
    for (const arg of [0, null, '', undefined, false]) {
      const x = new sb.sandbox.XMLHttpRequest()
      x.open('POST', blocked, arg)
      x.send()
      assert.equal(x.status, 200)
    }
    const x = new sb.sandbox.XMLHttpRequest()
    x.onreadystatechange = () => { if (x.readyState === 2) x.responseType = 'json' }
    x.open('GET', blocked)
    x.send()
    assert.equal(x.readyState, 1)
    await tick()
    assert.equal(x.response.code, 0)
    assert.equal(api.getStats().blockedXhr, 6)
    assert.equal(sends(sb).length, 0)
  })

  await test('R06 failed simulation rolls back and never counts', async () => {
    for (const mode of ['sealed', 'getter', 'partial']) {
      const sb = createSandbox(), api = user(sb), x = new sb.sandbox.XMLHttpRequest()
      x.open('POST', blocked)
      if (mode === 'sealed') Object.preventExtensions(x)
      if (mode === 'getter') Object.defineProperty(x, 'responseType', { get() { throw Error('type') } })
      if (mode === 'partial') Object.defineProperty(x, 'responseURL', { value: '' })
      x.send()
      await tick()
      assert.equal(api.getStats().blockedXhr, 0)
      assert.equal(sends(sb).length, 1)
      assert.equal(Object.hasOwn(x, 'readyState'), false)
    }
  })

  await test('R07 four distributions and transports on same-document navigation', async () => {
    for (const kind of ['user', 'umd', 'panel', 'component']) {
      const sb = createSandbox(), p = sb.sandbox, base = refs(p)
      const handle = await install(sb, kind)
      const ws = new p.WebSocket('wss://broadcastlv.chat.bilibili.com/sub')
      rewrite(handle.api)
      const pending = new p.XMLHttpRequest()
      pending.open('POST', room)
      p.location.href = outside
      pending.send('room_id=12')
      assert.equal(sends(sb)[0].url, room.replace('12', '34'))
      assert.equal(sends(sb)[0].body, 'room_id=34')
      await p.fetch(blocked)
      p.navigator.sendBeacon(blocked)
      const x = new p.XMLHttpRequest()
      x.open('POST', blocked)
      x.send()
      const frame = sb.makeDanmakuFrame({ uid: 9, roomid: 2 })
      ws.send(frame)
      assert.equal(ws.__sent[0], frame)
      assert.deepEqual(sb.seen.map(e => e.channel),
        ['ws-open', 'xhr-open', 'xhr-send', 'fetch', 'beacon', 'xhr-open', 'xhr-send', 'ws-send'])
      p.location.href = 'https://live.bilibili.com/blanc/42'
      await p.fetch(blocked)
      assert.equal(sb.seen.length, 8)
      handle.uninstall()
      assert.equal(diff(p, base), 0)
    }
  })

  await test('R07 R08 component reload releases lost API and room registrations', () => {
    for (const mode of ['delete', 'replace']) {
      const sb = createSandbox(), p = sb.sandbox, base = refs(p)
      const c = component(sb)
      c.entry()
      for (let i = 0; i < 3; i++) {
        if (mode === 'delete') delete p.__BILI_INVISIBLE__
        else Object.defineProperty(p, '__BILI_INVISIBLE__', { value: {}, configurable: true })
        c.reload()
        assert.equal(diff(p, base), 7)
      }
      p.location.href = outside
      c.reload()
      assert.equal(diff(p, base), 0)
      p.location.href = 'https://live.bilibili.com/43'
      c.reload()
      assert.equal(diff(p, base), 7)
      c.unload()
      assert.equal(diff(p, base), 0)
    }
  })

  await test('P2-04 reload and registration repair missing public API only', () => {
    for (const mode of ['delete', 'replace', 'accessor']) {
      const sb = createSandbox(), p = sb.sandbox, base = refs(p)
      const c = component(sb), handle = plugin(sb, 'panel').setup()
      const api = handle.api, foreign = {}
      let reads = 0
      c.entry()
      const installed = refs(p)
      for (const repair of [c.entry, c.reload, api.reload, () => plugin(sb, 'panel').setup().uninstall()]) {
        delete p.__BILI_INVISIBLE__
        if (mode !== 'delete') Object.defineProperty(p, '__BILI_INVISIBLE__', {
          configurable: true, ...(mode === 'replace' ? { value: foreign } : { get() { reads++ } }),
        })
        repair()
        const desc = Object.getOwnPropertyDescriptor(p, '__BILI_INVISIBLE__')
        assert.equal(desc.value, mode === 'delete' ? api : mode === 'replace' ? foreign : undefined)
        assert.equal(diff(p, installed), 0)
      }
      c.unload()
      handle.uninstall()
      assert.equal(diff(p, base), 0)
      assert.equal(reads, 0)
    }
  })

  await test('P2-04 component reacquires after external release and a different controller takes over', () => {
    const sb = createSandbox(), p = sb.sandbox, base = refs(p)
    const c = component(sb)
    c.entry()
    p.__BILI_INVISIBLE__.uninstall()
    assert.equal(diff(p, base), 0)
    const newer = plugin(sb, 'panel').setup()
    const hooks = refs(p)
    delete p.__BILI_INVISIBLE__
    c.reload()
    assert.equal(p.__BILI_INVISIBLE__, newer.api)
    newer.uninstall()
    assert.equal(diff(p, hooks), 0)
    c.unload()
    assert.equal(diff(p, base), 0)
  })

  await test('P2-05 missing controller symbol recovers across distributions in either release order', async () => {
    for (const [i, kind] of kinds.entries()) {
      for (const reverse of [false, true]) {
        const sb = createSandbox(), p = sb.sandbox, base = refs(p)
        const first = await install(sb, kind), controller = p[shared], hooks = refs(p)
        delete p[shared]
        const second = await install(sb, kinds[(i + 1) % kinds.length])
        assert.equal(second.api, first.api)
        assert.equal(p[shared], controller)
        assert.equal(diff(p, hooks), 0)
        const order = reverse ? [second, first] : [first, second]
        order[0].uninstall()
        assert.equal(diff(p, hooks), 0)
        order[1].uninstall()
        assert.equal(diff(p, base), 0)
        assert.equal(p[shared], undefined)
        assert.equal(p.__BILI_INVISIBLE__, undefined)
      }
    }
  })

  await test('R08 own, live, compatible controller required', () => {
    for (const mode of ['proto', 'inactive', 'stale', 'shape', 'version', 'getter']) {
      const sb = createSandbox(), p = sb.sandbox, base = refs(p)
      const panel = plugin(sb, 'panel')
      let calls = 0
      const foreign = { version: panel.version, active: true, acquire() { calls++ } }
      if (mode === 'proto') {
        Object.setPrototypeOf(p, Object.create(Object.getPrototypeOf(p), { [shared]: { value: foreign } }))
        const handle = panel.setup()
        assert.equal(diff(p, base), 7)
        handle.uninstall()
      } else {
        if (mode === 'inactive') {
          const handle = panel.setup()
          Object.defineProperty(p, shared, { configurable: false })
          handle.uninstall()
          assert.equal(p[shared].active, false)
        } else {
          if (mode === 'shape') foreign.acquire = 10
          if (mode === 'version') foreign.version = 'old'
          if (mode === 'stale') foreign.active = false
          if (mode === 'getter') Object.defineProperty(foreign, 'active', { get() { throw Error('inactive') } })
          Object.defineProperty(p, shared, { value: foreign })
        }
        assert.equal(panel.setup(), undefined)
        assert.equal(sb.warns.length, 1)
      }
      assert.equal(calls, 0)
      assert.equal(diff(p, base), 0)
    }
  })

  await test('R08 stale references cannot acquire and warning failures are contained', () => {
    const sb = createSandbox({ readyState: 'complete' }), p = sb.sandbox
    const original = refs(p)
    p.console.warn = () => { throw Error('unavailable console') }
    const panel = plugin(sb, 'panel')
    const handle = panel.setup(), saved = p[shared]
    handle.uninstall()
    assert.equal(saved.acquire('userscript'), undefined)
    assert.equal(p.__BILI_INVISIBLE_EARLY__, undefined)
    Object.defineProperty(p, shared, { value: saved })
    assert.equal(panel.setup(), undefined)
    assert.equal(diff(p, original), 0)
  })

  await test('R01 R08 legacy markers vs active standalone registration', () => {
    for (const key of ['biliLiveInvisible', '__BILI_INVISIBLE_EARLY__', '__BILI_INVISIBLE__']) {
      const sb = createSandbox()
      sb.sandbox[key] = true
      const api = user(sb)
      assert.equal(api.legacyConflict, true)
      assert.match(sb.warns[0], /移除旧版.*刷新/)
      api.uninstall()
      assert.equal(sb.sandbox[key], true)
    }
    const sb = createSandbox(), p = sb.sandbox
    const be = plugin(sb, 'panel').setup()
    for (let i = 0; i < 2; i++) {
      const api = user(sb)
      assert.equal(api.legacyConflict, false)
      assert.equal(p.__BILI_INVISIBLE_EARLY__, true)
      api.uninstall()
      api.uninstall()
      assert.equal(p.__BILI_INVISIBLE_EARLY__, undefined)
      assert.equal(p[shared].active, true)
    }
    be.uninstall()
    assert.equal(sb.warns.length, 0)
  })
}

module.exports = { run }
