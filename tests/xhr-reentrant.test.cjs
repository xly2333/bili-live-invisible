'use strict'

const assert = require('node:assert/strict')
const { createSandbox, blocked, room, user, tick, install, rewrite, refs, diff } = require('./fixtures.cjs')

async function run(test) {
  await test('failed open leaves no simulated request for send', async () => {
    const sb = createSandbox()
    const proto = sb.sandbox.XMLHttpRequest.prototype
    const openError = new Error('open'), sendError = new Error('send')
    let calls = 0
    proto.open = () => { throw openError }
    proto.send = () => { calls++; throw sendError }
    user(sb)
    const x = new sb.sandbox.XMLHttpRequest()
    assert.throws(() => x.open('GET', blocked), e => e === openError)
    assert.throws(() => x.send(), e => e === sendError)
    await tick()
    assert.equal(calls, 1)
    assert.equal(x.status, 0)
  })

  await test('disable during a simulated response finishes it and passes the next send through', async () => {
    const sb = createSandbox(), api = user(sb)
    const x = new sb.sandbox.XMLHttpRequest()
    const states = []
    x.onreadystatechange = () => {
      states.push(x.readyState)
      if (x.readyState === 2) api.set('enabled', false)
    }
    x.onloadend = () => states.push('end')
    x.open('GET', blocked)
    x.send()
    await tick()
    assert.deepEqual(states, [1, 2, 3, 4, 'end'])
    x.open('GET', blocked)
    x.send()
    assert.equal(sb.seen.at(-1).channel, 'xhr-send')
    assert.equal(x.status, 0)
  })

  const events = [2, 3, 4, 'load', 'loadend']
  for (const action of ['abort', 'open', 'uninstall']) {
    for (const at of events) {
      await test('EventTarget XHR ' + action + ' at ' + at, async () => {
        const sb = createSandbox()
        const api = user(sb)
        const xhr = new sb.sandbox.XMLHttpRequest()
        const log = []
        const listen = e => {
          const name = e.type === 'readystatechange' ? xhr.readyState : e.type
          log.push(name)
          if (name !== at) return
          if (action === 'abort') xhr.abort()
          if (action === 'open') xhr.open('GET', room)
          if (action === 'uninstall') api.uninstall()
        }
        for (const type of ['readystatechange', 'load', 'loadend']) xhr.addEventListener(type, listen)
        xhr.open('GET', blocked)
        xhr.send()
        assert.equal(xhr.readyState, 1)
        assert.equal(xhr.getResponseHeader('content-type'), null)
        assert.equal(xhr.getAllResponseHeaders(), '')
        await tick()
        const expected = [1, ...events.slice(0, events.indexOf(at) + 1)]
        if (action === 'abort' && (at === 2 || at === 3)) expected.push(4, 'loadend')
        if (action === 'open') expected.push(1)
        assert.deepEqual(log, expected)
        assert.equal(xhr.readyState, action === 'abort' ? 0 : 1)
        assert.equal(xhr.status, 0)
        assert.equal(xhr.getAllResponseHeaders(), '')
        assert.equal(xhr.response, '')
      })
    }
  }

  await test('sync XHR, response headers and reuse after uninstall', () => {
    const sb = createSandbox()
    const api = user(sb)
    const x = new sb.sandbox.XMLHttpRequest()
    const seen = []
    x.onreadystatechange = () => seen.push([x.readyState, x.getResponseHeader('Content-Type')])
    x.open('GET', blocked, false)
    x.send()
    assert.equal(x.readyState, 4)
    assert.deepEqual(seen, [[1, null], ...[2, 3, 4].map(i => [i, 'application/json; charset=utf-8'])])
    api.uninstall()
    x.open('GET', room)
    x.send()
    assert.equal(x.readyState, 1)
    assert.equal(x.status, 0)
    assert.equal(x.getAllResponseHeaders(), '')
    assert.equal(x.responseText, '')
    assert.equal(sb.seen.at(-1).channel, 'xhr-send')
  })

  await test('uninstall clears pending timers and completed instances', async () => {
    const sb = createSandbox()
    const api = user(sb)
    const requests = [false, true].map(asyncFlag => {
      const x = new sb.sandbox.XMLHttpRequest()
      x.open('GET', blocked, asyncFlag)
      x.send()
      return x
    })
    api.uninstall()
    await tick()
    for (const x of requests) {
      assert.equal(x.readyState, 1)
      assert.equal(x.status, 0)
      assert.equal(x.getAllResponseHeaders(), '')
      assert.equal(Object.hasOwn(x, 'readyState'), false)
      assert.throws(() => x.send(), { name: 'InvalidStateError' })
      assert.throws(() => x.open('BAD METHOD', room), { name: 'SyntaxError' })
      assert.throws(() => x.send(), { name: 'InvalidStateError' })
      x.open('GET', room)
      assert.equal(Object.hasOwn(x, 'send'), false)
      assert.equal(Object.hasOwn(x, 'open'), false)
      x.send()
    }
    assert.deepEqual(sb.seen.filter(e => e.channel === 'xhr-send').map(e => e.url), [room, room])
  })

  await test('P2-09 setRequestHeader follows simulated XHR phases across four endpoints', async () => {
    for (const kind of ['user', 'umd', 'panel', 'component']) {
      const sb = createSandbox(), p = sb.sandbox, handle = await install(sb, kind)
      const x = new p.XMLHttpRequest()
      const reject = () => assert.throws(() => x.setRequestHeader('X-Test', 'x'), { name: 'InvalidStateError' })
      x.onreadystatechange = () => { if (x.readyState >= 2) reject() }
      x.open('GET', blocked)
      x.send()
      reject()
      await tick()
      reject()
      x.abort()
      reject()
      handle.uninstall()
      reject()
      x.open('POST', room)
      x.setRequestHeader('X-Test', 'ok')
      x.send()
      assert.equal(sb.seen.at(-1).channel, 'xhr-send')
    }
  })

  await test('R05 reentrant abort, late preventExtensions and OPENED on reuse', async () => {
    const sb = createSandbox()
    user(sb)
    const x = new sb.sandbox.XMLHttpRequest(), log = []
    x.onreadystatechange = () => log.push(x.readyState)
    x.onabort = () => { log.push('abort'); x.abort() }
    x.onloadend = () => log.push('end@' + x.readyState)
    x.open('GET', blocked)
    x.send()
    Object.preventExtensions(x)
    x.abort()
    await tick()
    assert.deepEqual(log, [1, 4, 'abort', 'end@4'])
    assert.equal(x.status, 0)
    assert.equal(x.readyState, 0)
    x.open('POST', room)
    assert.deepEqual(log, [1, 4, 'abort', 'end@4', 1])
    x.send()
    assert.equal(sb.seen.at(-1).url, room)
  })

  await test('R05 R06 text and JSON remain consistent through completion and abort', () => {
    for (const type of ['text', 'json']) {
      const sb = createSandbox()
      user(sb)
      const x = new sb.sandbox.XMLHttpRequest()
      x.onreadystatechange = () => { if (x.readyState === 2) x.responseType = type }
      x.open('GET', blocked, false)
      x.send()
      if (type === 'text') assert.equal(x.responseText, x.response)
      else assert.throws(() => x.responseText, { name: 'InvalidStateError' })
      x.abort()
      assert.equal(x.response, type === 'text' ? '' : null)
      if (type === 'text') assert.equal(x.responseText, '')
      assert.equal(x.readyState, 0)
    }
  })

  await test('R05 teardown preserves later instance wrappers', () => {
    for (const key of ['open', 'send']) {
      const sb = createSandbox(), api = user(sb)
      const x = new sb.sandbox.XMLHttpRequest()
      x.open('GET', blocked)
      x.send()
      const previous = x[key]
      const later = (...args) => previous.apply(x, args)
      x[key] = later
      api.uninstall()
      assert.equal(x[key], later)
      assert.throws(() => x.send(), { name: 'InvalidStateError' })
      assert.equal(x.status, 0)
      x.open('GET', room)
      assert.equal(x[key], later)
      assert.equal(Object.hasOwn(x, key === 'open' ? 'send' : 'open'), false)
      x.send()
      assert.equal(sb.seen.at(-1).url, room)
    }
  })

  for (const kind of ['user', 'umd', 'panel', 'component']) {
    await test('P2-02/03 reserved XHR properties and late wrappers / ' + kind, async () => {
      for (const mode of ['pending', 'done', 'aborted', 'forward', 'failure', 'reserve']) {
        const sb = createSandbox(), p = sb.sandbox
        const handle = await install(sb, kind), x = new p.XMLHttpRequest()
        const trace = []
        for (const event of ['load', 'loadend', 'error']) x.addEventListener(event, () => trace.push(event))
        x.responseType = 'json'
        x.onreadystatechange = () => {
          if (x.readyState === 2) x.responseType = mode === 'failure' ? 'blob' : 'text'
        }
        if (mode === 'failure') p.Blob = class { constructor() { throw Error('late') } }
        if (mode === 'reserve') Object.defineProperty(x, 'responseText', { value: '' })
        x.open('POST', blocked)
        x.send()
        const sent = () => sb.seen.filter(e => e.channel === 'xhr-send').length
        if (mode === 'reserve') {
          assert.equal(handle.api.getStats().blockedXhr, 0)
          assert.equal(sent(), 1)
          assert.equal(Object.hasOwn(x, 'status'), false)
          assert.equal(Object.hasOwn(x, 'responseXML'), false)
          handle.uninstall()
          continue
        }
        for (const name of ['status', 'statusText', 'readyState', 'responseText', 'response', 'responseXML']) {
          assert.equal(typeof Object.getOwnPropertyDescriptor(x, name).get, 'function')
        }
        if (mode === 'forward') {
          for (const k of ['open', 'send']) {
            const original = x[k]
            x[k] = (...args) => original.apply(x, args)
          }
        }
        const methods = [x.open, x.send]
        Object.preventExtensions(x)
        if (mode === 'aborted') x.abort()
        if (mode !== 'pending') await tick()
        if (mode === 'failure') {
          assert.equal(x.status, 0)
          assert.deepEqual(trace, ['error', 'loadend'])
        }
        if (mode === 'done' || mode === 'forward') {
          assert.equal(x.responseText, '{"code":0}')
          assert.equal(x.response, x.responseText)
          assert.deepEqual(trace, ['load', 'loadend'])
        }
        assert.equal(handle.api.getStats().blockedXhr, 1)
        handle.uninstall()
        if (mode === 'forward') assert.deepEqual([x.open, x.send], methods)
        assert.throws(() => x.send(), { name: 'InvalidStateError' })
        assert.equal(sent(), 0)
        x.open('GET', room)
        x.send()
        assert.equal(sent(), 1)
      }
    })
  }

  await test('P1-02 protected generations transfer to a new controller only on successful reopen', async () => {
    for (const mode of ['pending', 'done']) {
      const sb = createSandbox(), p = sb.sandbox, original = refs(p)
      const header = p.XMLHttpRequest.prototype.setRequestHeader
      const first = await install(sb, 'user')
      rewrite(first.api)
      const x = new p.XMLHttpRequest()
      x.open('POST', mode === 'pending' ? room : blocked, false)
      if (mode === 'done') x.send()
      first.uninstall()
      const second = await install(sb, 'panel')
      second.api.reload({ rewriteRoomId: true, maskRoomId: '56' })
      assert.throws(() => x.open('BAD METHOD', room), { name: 'SyntaxError' })
      if (mode === 'done') assert.throws(() => x.send(), { name: 'InvalidStateError' })
      x.open('POST', room)
      x.send('room_id=12')
      const hit = sb.seen.at(-1)
      assert.equal(hit.url, room.replace('12', '56'))
      assert.equal(hit.body, 'room_id=56')
      second.uninstall()
      assert.equal(diff(p, original), 0)
      assert.equal(p.XMLHttpRequest.prototype.setRequestHeader, header)
      for (const key of ['open', 'send', 'setRequestHeader']) assert.equal(Object.hasOwn(x, key), false)
    }
  })

  await test('P1-02 OPENED teardown retains declared JSON until send and releases all hooks', async () => {
    for (const kind of ['user', 'umd', 'panel', 'component']) {
      const sb = createSandbox(), p = sb.sandbox, original = refs(p)
      const header = p.XMLHttpRequest.prototype.setRequestHeader
      const handle = await install(sb, kind)
      rewrite(handle.api)
      const x = new p.XMLHttpRequest()
      x.addEventListener('readystatechange', handle.uninstall, { once: true })
      x.open('POST', room)
      assert.equal(diff(p, original), 0)
      assert.equal(p.XMLHttpRequest.prototype.setRequestHeader, header)
      x.setRequestHeader('Content-Type', 'application/problem+json')
      x.send('room_id=12')
      assert.equal(sb.seen.at(-1).body, 'room_id=12')
      for (const key of ['open', 'send', 'setRequestHeader']) assert.equal(Object.hasOwn(x, key), false)
    }
  })

  await test('R05 one throwing instance accessor cannot strand a later timer', async () => {
    const sb = createSandbox(), api = user(sb)
    const requests = [new sb.sandbox.XMLHttpRequest(), new sb.sandbox.XMLHttpRequest()]
    let reads = 0
    for (const x of requests) {
      x.open('POST', blocked)
      x.send()
    }
    Object.defineProperty(requests[0], 'open', { get() { reads++; throw Error('unavailable') } })
    api.uninstall()
    await tick()
    assert.equal(reads, 0)
    for (const x of requests) {
      assert.equal(x.status, 0)
      assert.equal(Object.hasOwn(x, 'readyState'), false)
    }
  })
}

module.exports = { run }
