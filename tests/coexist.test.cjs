'use strict'

const assert = require('node:assert/strict')
const { createSandbox, blocked, refs, diff, install, user, plugin, component } = require('./fixtures.cjs')

function clean(page, original, count = 0) {
  assert.equal(diff(page, original), count)
  assert.equal(page.__BILI_INVISIBLE__, undefined)
  assert.equal(page.__BILI_INVISIBLE_EARLY__, undefined)
  assert.equal(Reflect.has(page, Symbol.for('bili-live-invisible.controller.v3')), false)
}

async function run(test) {
  for (const order of [
    ['user', 'umd', 'panel', 'component'], ['panel', 'component', 'user', 'umd'],
    ['umd', 'panel'], ['panel', 'panel'], ['component', 'user'],
  ]) {
    for (const reverse of [false, true]) {
      await test('shared controller ' + order + ' / ' + (reverse ? 'reverse' : 'fifo'), async () => {
        const sb = createSandbox()
        const p = sb.sandbox
        const original = refs(p)
        assert.notEqual(sb.globals, p)
        const handles = []
        let wrapped
        for (const k of order) {
          const handle = await install(sb, k)
          handles.push(handle)
          wrapped ??= refs(p)
          assert.equal(diff(p, wrapped), 0)
          assert.equal(diff(p, original), 7)
          assert.equal(handle.api, handles[0].api)
          assert.equal(p.__BILI_INVISIBLE__, handle.api)
          assert.equal(sb.globals.__BILI_INVISIBLE__, undefined)
        }
        handles.at(-1).api.set('enabled', false)
        await p.fetch(blocked)
        assert.equal(sb.seen.length, 1)
        handles[0].api.setConfig({ enabled: true })
        if (reverse) handles.reverse()
        while (handles.length) {
          const h = handles.shift()
          h.uninstall()
          h.uninstall()
          if (!handles.length) break
          assert.equal(p.__BILI_INVISIBLE__, handles[0].api)
          assert.equal(diff(p, wrapped), 0)
          await p.fetch(blocked)
          assert.equal(sb.seen.length, 1)
        }
        clean(p, original)
        assert.equal(Object.hasOwn(p.navigator, 'sendBeacon'), false)
      })
    }
  }

  await test('separate script realms share only the target page', async () => {
    const standalone = createSandbox()
    const page = standalone.sandbox, original = refs(page)
    const api = user(standalone)
    const handles = []
    for (const kind of ['panel', 'umd', 'component']) {
      const sb = createSandbox({ globals: { unsafeWindow: page } })
      const local = refs(sb.sandbox)
      const handle = await install({ ...sb, sandbox: page }, kind)
      assert.equal(handle.api, api)
      assert.equal(diff(sb.sandbox, local), 0)
      assert.equal(sb.globals.__BILI_INVISIBLE__, undefined)
      handles.push(handle)
    }
    api.uninstall()
    for (const handle of handles) handle.uninstall()
    clean(page, original)
  })

  await test('write then throw rolls back the failing setter itself', () => {
    const sb = createSandbox(), p = sb.sandbox
    const original = refs(p)
    let value = original[4]
    Object.defineProperty(p.navigator, 'sendBeacon', {
      get: () => value,
      set(v) { value = v; if (v !== original[4]) throw Error('partial') },
    })
    assert.throws(() => user(sb))
    clean(p, original)
  })

  await test('repeat setup, component entry, unload and reload', async () => {
    const sb = createSandbox()
    const p = sb.sandbox, original = refs(p)
    const mod = plugin(sb, 'panel')
    const a = mod.setup(), b = mod.setup()
    a.uninstall()
    assert.equal(b.api, p.__BILI_INVISIBLE__)
    b.uninstall()
    clean(p, original)
    const c = component(sb)
    c.entry()
    c.entry()
    c.reload()
    assert.equal(diff(p, original), 7)
    c.unload()
    clean(p, original)
    c.reload()
    assert.equal(diff(p, original), 7)
    c.unload()
    clean(p, original)
  })

  await test('later wrappers survive, captured hooks become inert', async () => {
    const sb = createSandbox()
    const p = sb.sandbox, original = refs(p)
    const api = user(sb)
    const wrapped = p.fetch
    const third = (...args) => wrapped(...args)
    p.fetch = third
    const descriptor = Object.getOwnPropertyDescriptor(p.navigator, 'sendBeacon')
    Object.defineProperty(p.navigator, 'sendBeacon', { ...descriptor, enumerable: false })
    api.uninstall()
    clean(p, original, 2)
    assert.equal(p.fetch, third)
    assert.equal(p.navigator.sendBeacon, descriptor.value)
    await p.fetch(blocked)
    p.navigator.sendBeacon(blocked)
    assert.equal(sb.seen.length, 2)
  })

  await test('original own descriptors restored', () => {
    const sb = createSandbox(), p = sb.sandbox
    Object.defineProperty(p, 'fetch', { configurable: false, enumerable: false })
    const desc = Object.getOwnPropertyDescriptor(p, 'fetch')
    const original = refs(p)
    user(sb).uninstall()
    clean(p, original)
    assert.deepEqual(Object.getOwnPropertyDescriptor(p, 'fetch'), desc)
  })

  for (const fault of ['fetch', 'xhr', 'beacon', 'ws', 'api']) {
    await test('transactional rollback / ' + fault, () => {
      const sb = createSandbox(), p = sb.sandbox
      const original = refs(p)
      if (fault === 'fetch') Object.defineProperty(p, 'fetch', { writable: false })
      if (fault === 'xhr') Object.defineProperty(p.XMLHttpRequest.prototype, 'abort', { writable: false })
      if (fault === 'beacon') Object.defineProperty(p.navigator, 'sendBeacon', {
        get: () => original[4], set() { throw Error('unavailable') },
      })
      if (fault === 'ws') Object.defineProperty(p, 'WebSocket', { writable: false })
      if (fault === 'api') Object.defineProperty(p, '__BILI_INVISIBLE__', { configurable: false })
      assert.throws(() => user(sb))
      clean(p, original)
    })
  }

  await test('restore exception does not strand other hooks', () => {
    const sb = createSandbox(), p = sb.sandbox
    const original = refs(p)
    let ws = p.WebSocket
    Object.defineProperty(p, 'WebSocket', {
      get: () => ws,
      set(v) { if (v === original[5]) throw Error('restore'); ws = v },
    })
    const api = user(sb)
    api.uninstall()
    api.uninstall()
    clean(p, original, 1)
    assert.notEqual(p.WebSocket, original[5])
    assert.equal(p.WebSocket.prototype.send, original[6])
  })
}

module.exports = { run }
