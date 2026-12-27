'use strict'

const assert = require('node:assert/strict')
const { createSandbox, blocked, room, rewrite, user, tick } = require('./fixtures.cjs')
const bytes = new Uint8Array([255, 255, 255, 0])
function setup() {
  const sb = createSandbox()
  const api = user(sb)
  rewrite(api)
  return { ...sb, api }
}

async function run(test) {
  await test('changing diagnostics while blocked cannot release a request', async () => {
    const { sandbox: p, seen, api } = setup()
    const task = p.fetch(blocked)
    api.set('debug', true)
    await task
    assert.equal(seen.length, 0)
    assert.equal(api.getStats().blockedFetch, 1)
    const next = p.fetch(blocked)
    api.set('blockAnalytics', false)
    await next
    assert.equal(seen.length, 0)
    await p.fetch(blocked)
    assert.equal(seen.length, 1)
  })

  await test('ordinary fetch snapshots the body before the caller can mutate it', async () => {
    const values = []
    const sb = createSandbox({ fetch(input, init) {
      values.push(init.body.get('x'))
      return Promise.resolve(new Response())
    } })
    user(sb)
    const body = new FormData()
    body.append('x', 'before')
    const task = sb.sandbox.fetch('https://example.org/', { method: 'POST', body })
    body.set('x', 'after')
    await task
    assert.deepEqual(values, ['before'])
  })

  await test('inherited and non-enumerable RequestInit fields survive both rewrite paths', async () => {
    const { sandbox: p, seen } = setup()
    for (const url of [room, room.split('?')[0]]) {
      const req = new Request(url, {
        method: 'POST', body: '{"room_id":12}', signal: AbortSignal.abort(),
        headers: { 'Content-Type': 'application/json' },
      })
      const options = Object.create({ signal: null, credentials: 'omit' })
      Object.defineProperty(options, 'priority', { value: 'high' })
      await p.fetch(req, options)
      const { input, init } = seen.at(-1)
      assert.equal(init.priority, 'high')
      assert.equal(init.signal, null)
      const sent = new Request(input, init)
      assert.equal(sent.credentials, 'omit')
      assert.equal(sent.signal.aborted, false)
      assert.deepEqual(await sent.json(), { room_id: 34 })
    }
  })

  await test('P2-01 inherited mode/cache are validated before stream transfer', async () => {
    const { sandbox: p, seen } = setup()
    const bad = new Request(room, { method: 'POST', body: '{"room_id":12}', mode: 'same-origin', cache: 'only-if-cached' })
    await assert.rejects(p.fetch(bad, { mode: 'cors' }), TypeError)
    assert.equal(bad.bodyUsed, false)
    assert.equal(await bad.text(), '{"room_id":12}')
    const good = new Request(room, { method: 'POST', body: '{"room_id":12}', mode: 'same-origin' })
    await p.fetch(good, { cache: 'only-if-cached' })
    assert.equal(seen.at(-1).init.body, '{"room_id":34}')
    assert.equal(good.bodyUsed, true)
    await assert.rejects(p.fetch(good, { cache: 'only-if-cached' }), TypeError)
  })

  for (const kind of ['ArrayBuffer', 'view', 'blob', 'multipart', 'unknown', 'null', 'bad-utf8']) {
    await test('native Request bytes / ' + kind, async () => {
      const { sandbox: p, seen } = setup()
      const form = new FormData()
      form.append('file', new Blob([bytes]), 'x.bin')
      const bodies = { ArrayBuffer: bytes.buffer, view: bytes, blob: new Blob([bytes]), multipart: form,
        unknown: JSON.stringify({ room_id: 12 }), null: null, 'bad-utf8': bytes }
      const headers = {}
      if (kind === 'unknown') headers['content-type'] = 'application/octet-stream'
      if (kind === 'bad-utf8') headers['content-type'] = 'application/json'
      const req = new Request(room, { method: 'POST', body: bodies[kind], headers })
      const before = await req.clone().arrayBuffer()
      await p.fetch(req)
      const sent = new Request(seen[0].input, seen[0].init)
      assert.equal(sent.url, kind === 'null' ? room.replace('12', '34') : room)
      assert.equal(sent.headers.get('content-type'), req.headers.get('content-type'))
      assert.equal(sent.body === null, kind === 'null')
      assert.deepEqual(await sent.arrayBuffer(), before)
    })
  }

  await test('explicit body, null signal detaches, priority retained', async () => {
    const { sandbox: p, seen } = setup()
    const req = new Request(room, { method: 'POST', body: 'original', signal: AbortSignal.abort() })
    await p.fetch(req, { body: bytes, signal: null, priority: 'high' })
    const { input, init } = seen[0]
    assert.equal(init.priority, 'high')
    assert.equal(init.signal, null)
    const sent = new Request(input, init)
    assert.equal(sent.signal.aborted, false)
    assert.deepEqual(await sent.arrayBuffer(), bytes.buffer)
    assert.equal(await req.text(), 'original')
  })

  for (const type of ['application/octet-stream', 'application/json', 'text/plain']) {
    await test('open upload reaches transport before EOF / ' + type, async () => {
      const { sandbox: p, seen } = setup()
      let ctrl
      const body = new ReadableStream({ start(c) { ctrl = c } })
      const req = new Request(room, {
        method: 'POST', headers: { 'content-type': type }, body, duplex: 'half',
      })
      const task = p.fetch(req)
      await tick()
      const started = seen.length
      ctrl.enqueue(bytes)
      ctrl.close()
      await task
      assert.equal(started, 1)
      const { input, init } = seen[0]
      assert.equal(input.duplex, 'half')
      assert.equal(input.url, room)
      assert.deepEqual(await new Request(input, init).arrayBuffer(), bytes.buffer)
    })
  }

  await test('abort before intercepted request or while preparing', async () => {
    const { sandbox: p, seen, api } = setup()
    const signal = AbortSignal.abort()
    await assert.rejects(p.fetch(blocked, { signal }), { name: 'AbortError' })
    await assert.rejects(p.fetch(new Request(blocked, { signal })), { name: 'AbortError' })
    const ctrl = new AbortController()
    const task = p.fetch(blocked, { signal: ctrl.signal })
    ctrl.abort()
    await assert.rejects(task, { name: 'AbortError' })
    assert.equal(api.getStats().blockedFetch, 0)
    assert.equal((await p.fetch(new Request(blocked, { signal }), { signal: null })).status, 200)
    assert.equal(seen.length, 0)
  })

  await test('explicit content type override protects opaque request bytes', async () => {
    const { sandbox: p, seen } = setup()
    const req = new Request(room, {
      method: 'POST', body: '{"room_id":12}', headers: { 'content-type': 'application/json' },
    })
    await p.fetch(req, { headers: { 'content-type': 'application/octet-stream' } })
    const sent = new Request(seen[0].input, seen[0].init)
    assert.equal(await sent.text(), '{"room_id":12}')
  })

  for (const mode of ['disable', 'uninstall', 'abort']) {
    await test('during async preparation / ' + mode, async () => {
      const { sandbox: p, seen, api } = setup()
      const ctrl = new AbortController()
      const req = new Request(room, {
        method: 'POST', body: '{"room_id":12}', headers: { 'content-type': 'application/json' },
        signal: ctrl.signal,
      })
      const task = p.fetch(req)
      if (mode === 'abort') {
        ctrl.abort()
        await assert.rejects(task, { name: 'AbortError' })
        assert.equal(seen.length, 0)
      } else {
        if (mode === 'disable') api.set('enabled', false)
        else api.uninstall()
        await task
        assert.equal(seen.length, 1)
        assert.equal(req.bodyUsed, true)
        assert.equal(seen[0].url, room.replace('12', '34'))
        assert.equal(seen[0].init.body, '{"room_id":34}')
      }
    })
  }
}

module.exports = { run }
