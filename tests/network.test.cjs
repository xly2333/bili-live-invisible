'use strict'

const assert = require('node:assert/strict')
const http = require('node:http')
const { once } = require('node:events')
const { createSandbox, room, install, rewrite, user } = require('./fixtures.cjs')

async function withServer(handler, action) {
  const server = http.createServer(handler)
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    await action('http://127.0.0.1:' + server.address().port)
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}

async function loopback(check) {
  const hits = []
  await withServer((req, res) => {
    let data = ''
    req.on('data', buf => { data += buf })
    req.on('end', () => {
      hits.push([req.method, req.url, data])
      if (req.url === '/status') res.writeHead(500).end()
      else req.socket.destroy()
    })
  }, async origin => {
    for (const [name, kinds] of Object.entries({
      native: [], single: ['user'], disabled: ['user'], double: ['user', 'panel'],
      triple: ['user', 'umd', 'panel'], rewritten: ['user'], status: ['panel'],
    })) {
      hits.length = 0
      const sb = createSandbox({
        fetch(input, init) {
          const url = new URL(input.url ?? input)
          return fetch(origin + url.pathname + url.search, init)
        },
      })
      const page = sb.sandbox
      for (const kind of kinds) await install(sb, kind)
      if (name === 'disabled') page.__BILI_INVISIBLE__.set('enabled', false)
      if (name === 'rewritten') rewrite(page.__BILI_INVISIBLE__)
      const url = name === 'rewritten' ? room : origin + '/' + name
      const request = page.fetch(url, { method: 'POST', body: 'sample' })
      if (name === 'status') assert.equal((await request).status, 500)
      else await assert.rejects(request, TypeError)
      check(name, hits, name === 'rewritten' ? '/room?room_id=34' : '/' + name)
    }
  })
}

function roomServer(origin) {
  const sb = createSandbox({ fetch })
  // Classify only our own listener as a room host. Keep the original native
  // Request, body and redirect machinery all the way to the loopback socket.
  sb.sandbox.URL = class extends URL {
    get hostname() { return this.origin === origin ? 'api.live.bilibili.com' : super.hostname }
  }
  const api = user(sb)
  rewrite(api)
  return { page: sb.sandbox, api, url: origin + '/room?room_id=12' }
}

async function upload() {
  const first = Promise.withResolvers()
  const received = []
  await withServer((req, res) => {
    const chunks = []
    req.on('data', chunk => {
      chunks.push(chunk)
      if (req.headers['content-type'] === 'text/plain') first.resolve()
    })
    req.on('end', () => {
      received.push({ body: Buffer.concat(chunks), url: req.url, method: req.method })
      res.writeHead(204).end()
    })
  }, async origin => {
    const { page, url } = roomServer(origin)
    const bytes = new Uint8Array([255, 0, 128, 254])
    const form = new FormData()
    form.append('file', new Blob([bytes]), 'x.bin')
    for (const body of [bytes, form]) {
      const req = new Request(url, { method: 'POST', body })
      const expected = Buffer.from(await req.clone().arrayBuffer())
      assert.equal((await page.fetch(req)).status, 204)
      assert.ok(received.at(-1).body.equals(expected), 'server received different bytes')
    }

    let stream
    const req = new Request(url, {
      method: 'POST', headers: { 'Content-Type': 'text/plain' }, duplex: 'half',
      body: new ReadableStream({ start(c) { stream = c } }),
    })
    const task = page.fetch(req)
    stream.enqueue(bytes)
    let timeout
    try {
      await Promise.race([first.promise, task.then(() => { throw Error('early EOF') }),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(Error('upload stalled before EOF')), 3000)
        })])
    } finally {
      clearTimeout(timeout)
      stream.enqueue(bytes)
      stream.close()
      await task
    }
    assert.equal(received.length, 3)
    assert.ok(received[2].body.equals(Buffer.concat([bytes, bytes])))
    for (const hit of received) {
      assert.equal(hit.method, 'POST')
      assert.equal(hit.url, '/room?room_id=12')
    }
  })
}

async function run(test) {
  await test('loopback byte parity and first upload chunk received before EOF', upload)
  await test('loopback HTTP disconnects and 500, single through triple', () =>
    loopback((name, hits, url) => assert.deepEqual(hits, [['POST', url, 'sample']], name)))

  for (const mode of ['enabled', 'disabled', 'rewrite', 'parse-error']) {
    await test('native failures propagate once / ' + mode, async () => {
      const sb = createSandbox()
      const p = sb.sandbox
      const err = new Error('native failure')
      const counts = [0, 0, 0, 0, 0]
      const fail = i => () => { counts[i]++; throw err }
      p.fetch = fail(0)
      const proto = p.XMLHttpRequest.prototype
      proto.open = fail(1)
      proto.send = fail(2)
      p.navigator.sendBeacon = fail(3)
      p.WebSocket.prototype.send = fail(4)
      const api = user(sb)
      if (mode === 'disabled') api.set('enabled', false)
      if (mode === 'rewrite') rewrite(api)
      const url = mode === 'parse-error' ? { toString() { throw Error('parse') } } : room
      const xhr = new p.XMLHttpRequest()
      const ws = new p.WebSocket('wss://example.org')
      await assert.rejects(async () => p.fetch(url), e => e === err)
      for (const send of [() => xhr.open('GET', url), () => xhr.send(),
        () => p.navigator.sendBeacon(url), () => ws.send('data')]) {
        assert.throws(send, e => e === err)
      }
      assert.deepEqual(counts, [1, 1, 1, 1, 1])
    })
  }
}
module.exports = { withServer, roomServer, loopback, run }
