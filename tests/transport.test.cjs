'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { createSandbox, refs, diff, install, user, room, blocked, ROOT, files, read } = require('./fixtures.cjs')
const { withServer, roomServer } = require('./network.test.cjs')

function observe(action) {
  const hits = []
  return withServer((req, res) => {
    const chunks = []
    req.on('data', b => chunks.push(b))
    req.on('end', () => {
      const url = new URL(req.url, 'http://localhost')
      hits.push({ method: req.method, url: req.url, body: Buffer.concat(chunks), type: req.headers['content-type'], label: req.headers['x-test'] })
      if (url.pathname === '/drop') return req.socket.destroy()
      if (url.pathname === '/redirect') {
        return res.writeHead(Number(url.searchParams.get('status')), { location: '/target' }).end()
      }
      res.writeHead(204).end()
    })
  }, origin => action(origin, hits))
}

async function migration(origin, hits) {
  // Preserve the reviewed HEAD as the comparison point after the next release.
  const old = execFileSync('git', ['show', '555d7ee:' + files.user], { cwd: ROOT, encoding: 'utf8' })
  assert.match(old, /@version\s+3\.0\.0/)
  assert.equal(/@version\s+(\S+)/.exec(read(files.user))?.[1], JSON.parse(read('package.json')).version)
  for (const legacy of [false, true]) {
    const sb = createSandbox({ fetch }), p = sb.sandbox
    const original = refs(p)
    if (legacy) sb.runScript(old, 'legacy.js', { window: p, self: p })
    const handles = []
    for (const kind of ['panel', 'umd', 'user', 'component']) handles.push(await install(sb, kind))
    const api = handles[0].api
    assert.equal(api.legacyConflict, legacy)
    assert.equal(sb.warns.some(line => /移除旧版.*刷新/.test(line)), legacy)
    for (const enabled of [true, false]) {
      api.set('enabled', enabled)
      await assert.rejects(p.fetch(origin + '/drop', { method: 'POST', body: 'sample' }), TypeError)
      assert.deepEqual(hits.splice(0).map(h => h.method), legacy ? ['POST', 'POST'] : ['POST'])
    }
    for (const handle of handles) handle.uninstall()
    assert.equal(diff(p, original), legacy ? 7 : 0)
    if (legacy) p.__BILI_INVISIBLE__.uninstall()
    assert.equal(diff(p, original), 0)
  }
}

async function uses(origin, hits, concurrent) {
  const { page, url } = roomServer(origin)
  for (const mode of ['native', 'neither', 'url-only', 'body-only', 'both', 'drop']) {
    hits.length = 0
    const change = ['body-only', 'both', 'drop'].includes(mode)
    const input = mode === 'drop' ? origin + '/drop' :
      mode === 'both' || mode === 'url-only' ? url : origin + '/room'
    const req = new Request(input, { method: 'POST', body: change ? '{"roomid":12}' : 'plain' })
    const send = mode === 'native' ? fetch : page.fetch
    const first = send(req)
    assert.ok(req.bodyUsed || req.body.locked)
    const check = mode === 'drop' ? assert.rejects(first, TypeError) : first.then(r => assert.equal(r.status, 204))
    if (!concurrent) await check
    await Promise.all([check, assert.rejects(send(req), TypeError)])
    assert.equal(req.bodyUsed, true)
    assert.equal(hits.length, 1, mode)
    assert.equal(hits[0].body.toString(), change ? '{"roomid":34}' : 'plain')
    assert.equal(hits[0].url, mode === 'both' ? '/room?room_id=34' : new URL(input).pathname + new URL(input).search)
  }
  const req = new Request(url, { method: 'POST', body: 'keep' })
  for (let i = 0; i < 2; i++) {
    await page.fetch(req, { body: '{"roomid":12}' })
    assert.equal(hits.at(-1).body.toString(), '{"roomid":34}')
    assert.equal(req.bodyUsed, false)
  }
  await page.fetch(req, { body: null })
  assert.equal(req.bodyUsed, true)
  assert.equal(hits.at(-1).body.toString(), 'keep')
}

async function redirects(origin, hits, status) {
  const { page } = roomServer(origin)
  const url = origin + '/redirect?room_id=12&status=' + status
  const form = new FormData()
  form.append('file', new Blob(['binary']), 'file.bin')
  let nativeMultipart
  const bytes = Uint8Array.of(0, 128, 255, 1)
  for (const body of [bytes, bytes.buffer, new Uint16Array(bytes.buffer), form, new Blob([bytes]),
    new URLSearchParams('a=b'), 'text', null]) {
    for (const kind of ['native', 'explicit', 'override', 'inherited']) {
      hits.length = 0
      const options = { method: 'POST', body }
      const input = kind === 'explicit' || kind === 'native' ? url :
        new Request(url, kind === 'override' ? { method: 'POST' } : options)
      const result = kind === 'native' ? await fetch(input, options) :
        await page.fetch(input, kind === 'inherited' ? undefined : options)
      assert.equal(result.status, 204)
      assert.equal(hits.length, 2)
      assert.deepEqual(hits.map(h => h.method), ['POST', 'POST'])
      const mask = kind !== 'native' && (kind !== 'inherited' || body === null)
      assert.equal(hits[0].url, '/redirect?room_id=' + (mask ? '34' : '12') + '&status=' + status)
      assert.equal(hits[1].url, '/target')
      if (body === form) {
        const outcome = []
        for (const hit of hits) {
          // Parse exactly what the server received, including the wire boundary.
          const match = /^multipart\/form-data; boundary=(.+)$/i.exec(hit.type)
          assert.ok(match)
          const matches = hit.body.toString().startsWith('--' + match[1] + '\r\n')
          const response = new Response(hit.body, { headers: { 'content-type': hit.type } })
          let parsed = false
          try {
            const data = await response.formData()
            assert.equal(await data.get('file').text(), 'binary')
            assert.equal(data.get('file').name, 'file.bin')
            parsed = true
          } catch (error) {
            if (matches || !(error instanceof TypeError)) throw error
          }
          outcome.push([matches, parsed])
        }
        if (kind === 'native') {
          nativeMultipart = outcome
          assert.deepEqual(outcome[0], [true, true])
          if (process.versions.node === '24.24.0') assert.deepEqual(outcome[1], [false, false])
          console.log('multipart', status, 'boundary/parsed', JSON.stringify(outcome))
        } else assert.deepEqual(outcome, nativeMultipart, kind)
      } else assert.deepEqual(hits[0].body, hits[1].body)
    }
  }
}

async function snapshots(origin, hits) {
  const { page, api, url } = roomServer(origin)
  for (const iterator of [false, true]) {
    api.set('maskRoomId', '34')
    const req = new Request(url, { method: 'POST', body: '{"roomid":12}' })
    const headers = new Headers({ 'content-type': 'application/json', 'x-test': 'before' })
    const ctrl = new AbortController()
    const init = { method: 'POST', headers: iterator ? headers.entries() : headers, signal: ctrl.signal }
    Object.defineProperty(init, 'extra', { enumerable: true, get() { throw Error('unknown field') } })
    const result = page.fetch(req, init)
    headers.set('x-test', 'after')
    Object.assign(init, { method: 'PUT', headers: {}, signal: AbortSignal.abort() })
    api.set('maskRoomId', '56')
    assert.equal((await result).status, 204)
    const hit = hits.at(-1)
    assert.deepEqual([hit.method, hit.label, hit.url, hit.body.toString()],
      ['POST', 'before', '/room?room_id=34', '{"roomid":34}'])
    const original = { signal: ctrl.signal }
    const task = page.fetch(new Request(url, { method: 'POST', body: 'plain' }), original)
    original.signal = null
    ctrl.abort()
    await assert.rejects(task, { name: 'AbortError' })
  }
  assert.equal(hits.length, 2)
}

async function run(test) {
  await test('R01 legacy 555d7ee retries twice vs four current clients once', () => observe(migration))
  for (const concurrent of [false, true]) {
    await test('R02 reuse, failure and override / ' + (concurrent ? 'parallel' : 'serial'),
      () => observe((origin, hits) => uses(origin, hits, concurrent)))
  }
  await test('P2-01 invalid init keeps the original stream unlocked and readable', () => observe(async (origin, hits) => {
    const { page, url } = roomServer(origin)
    for (const init of [{ method: 'GET' }, { method: 'head' }, { method: 'BAD METHOD' }, { method: 'TRACE' },
      { mode: 'bad' }, { signal: {} }, { headers: [['bad name', 'x']] }]) {
      for (const send of [fetch, page.fetch]) {
        const req = new Request(url, { method: 'POST', body: '{"room_id":12}' })
        const old = req.body
        await assert.rejects(send(req, init), TypeError)
        assert.equal(req.body, old)
        assert.equal(old.locked, false)
        assert.equal(req.bodyUsed, false)
        assert.equal(await req.text(), '{"room_id":12}')
      }
    }
    assert.equal(hits.length, 0)
  }))

  await test('P1-03/04 P2-01 loopback small bodies, inherited headers and exact JSON bytes', () =>
    observe(async (origin, hits) => {
      const { page, url } = roomServer(origin)
      const json = 'application/json', form = 'application/x-www-form-urlencoded'
      const plain = '{"room_id":12}'
      for (const [kind, body, type] of [
        ['text', plain, 'text/plain'], ['json', plain, json], ['iterator', plain, json],
        ['form', 'field name=x&room_id=34&room_id=12', form], ['clone', plain, json],
        ['limit', plain.padEnd(65536), json],
      ]) {
        const headers = new Headers({ 'content-type': type })
        const request = new Request(url, { method: 'POST', headers, body })
        const req = kind === 'clone' ? request.clone() : request
        await page.fetch(req, kind === 'iterator' ? { headers: headers.entries() } : undefined)
        assert.equal(req.bodyUsed, true)
        const hit = hits.pop()
        assert.equal(hit.url, '/room?room_id=34')
        const expected = kind === 'form' ? 'field+name=x&room_id=34' :
          kind === 'limit' ? '{"room_id":34}'.padEnd(65536) : '{"room_id":34}'
        assert.equal(hit.body.toString(), expected, kind)
      }
      for (const type of [json, 'application/problem+json', 'text/plain']) {
        const body = ' { "room_id":34, "link":"https://example.org/?a=b&room_id=12" } '
        const init = { method: 'POST', body, headers: { 'content-type': type } }
        await page.fetch(url, init)
        await page.fetch(new Request(url, init))
        assert.equal(hits.length, 2)
        for (const hit of hits.splice(0)) assert.deepEqual(hit.body, Buffer.from(body))
      }
    }))

  await test('R03 call-time method, iterator, headers, signal and config', () => observe(snapshots))
  for (const status of [307, 308]) {
    await test('R04 replayable redirect / ' + status, () => observe((origin, hits) => redirects(origin, hits, status)))
  }
  await test('R12 native identity, throw, beacon receiver and open return', async () => {
    const sb = createSandbox(), page = sb.sandbox
    const promise = Promise.resolve(1), error = Error('sync')
    page.fetch = url => { if (url === room) throw error; return promise }
    page.navigator.sendBeacon = function () { return this }
    page.XMLHttpRequest.prototype.open = () => 42
    const api = user(sb)
    for (const mode of ['enabled', 'disabled', 'outside']) {
      api.set('enabled', mode !== 'disabled')
      if (mode === 'outside') page.location.href = 'https://live.bilibili.com/'
      assert.equal(page.fetch('https://example.org/'), promise)
      assert.throws(() => page.fetch(room), e => e === error)
      const beacon = page.navigator.sendBeacon
      assert.equal(beacon.call(page, room), page)
      assert.equal(beacon(room), page.navigator)
      assert.equal(new page.XMLHttpRequest().open('POST', room), 42)
    }
  })
  await test('R13 native constraints before mock and original abort reason', async () => {
    const sb = createSandbox(), page = sb.sandbox, api = user(sb)
    const reason = new DOMException('deadline', 'TimeoutError')
    await assert.rejects(page.fetch(blocked, { signal: AbortSignal.abort(reason) }), e => e === reason)
    const used = new Request(blocked, { method: 'POST', body: 'test' })
    const locked = used.clone()
    await used.text()
    const reader = locked.body.getReader()
    for (const [input, init] of [[used], [locked], [blocked, { method: 'GET', body: 'x' }],
      [blocked, { method: 'HEAD', body: 'x' }], [blocked, { method: 'BAD METHOD' }],
      [blocked, { method: 'TRACE' }], [blocked, { signal: {} }]]) {
      assert.throws(() => new Request(input, init), TypeError)
      await assert.rejects(page.fetch(input, init), TypeError)
    }
    reader.releaseLock()
    assert.equal(sb.seen.length, 0)
    assert.equal(api.getStats().blockedFetch, 0)
    assert.equal((await page.fetch(locked)).status, 200)
    assert.equal(locked.bodyUsed, true)
    await assert.rejects(page.fetch(locked), TypeError)
  })
}

module.exports = { run }
