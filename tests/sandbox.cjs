'use strict'

const vm = require('node:vm')

function createFakeXHRFactory(seen) {
  return class TestXHR extends EventTarget {
    #state = 0
    #sent = false
    #url = ''
    responseType = ''
    get readyState() { return this.#state }
    get status() { return 0 }
    get statusText() { return '' }
    get response() { return !this.responseType || this.responseType === 'text' ? '' : null }
    get responseText() {
      if (this.responseType && this.responseType !== 'text') throw new DOMException('Not text', 'InvalidStateError')
      return ''
    }
    get responseURL() { return '' }
    getResponseHeader() { return null }
    getAllResponseHeaders() { return '' }
    open(method, url, ...rest) {
      if (!/^[!#$%&'*+.^_\x60|~\w-]+$/.test(method)) throw new DOMException('Method', 'SyntaxError')
      if (/^(connect|trace|track)$/i.test(method)) throw new DOMException('Method', 'SecurityError')
      const next = String(url)
      try { new URL(next, 'https://live.bilibili.com/') } catch { throw new DOMException('URL', 'SyntaxError') }
      const notify = this.#state !== 1
      this.#sent = false
      this.#state = 1
      this.#url = next
      seen.push({ channel: 'xhr-open', method, url: next, rest })
      if (notify) this.dispatchEvent(new Event('readystatechange'))
    }
    setRequestHeader(key, value) {
      if (this.#state !== 1 || this.#sent) throw new DOMException('Not opened', 'InvalidStateError')
      seen.push({ channel: 'xhr-header', key, value })
    }
    send(body) {
      if (this.#state !== 1 || this.#sent) throw new DOMException('Not opened', 'InvalidStateError')
      this.#sent = true
      seen.push({ channel: 'xhr-send', url: this.#url, body })
    }
    abort() {
      if (this.#sent) {
        this.#sent = false
        this.#state = 4
        for (const name of ['readystatechange', 'abort', 'loadend']) this.dispatchEvent(new Event(name))
      }
      if (this.#state === 4) this.#state = 0
    }
    dispatchEvent(event) {
      const result = super.dispatchEvent(event)
      this['on' + event.type]?.(event)
      return result
    }
  }
}

function createFakeWSFactory(seen) {
  class FakeWS {
    constructor(url, protocols) {
      this.url = String(url)
      this.protocols = protocols
      this.readyState = FakeWS.OPEN
      this.__sent = []
      seen.push({ channel: 'ws-open', url: this.url, protocols })
    }
    close() {
      this.readyState = FakeWS.CLOSED
    }
  }
  FakeWS.prototype.send = function send(data) {
    this.__sent.push(data)
    seen.push({ channel: 'ws-send', url: this.url, data })
  }
  FakeWS.CONNECTING = 0
  FakeWS.OPEN = 1
  FakeWS.CLOSING = 2
  FakeWS.CLOSED = 3
  return FakeWS
}

function makeDanmakuFrame(payloadObj, opts = {}) {
  const { protoVer = 1, op = 7, seq = 1, rawBytes } = opts
  const bodyBytes =
    rawBytes !== undefined
      ? rawBytes instanceof Uint8Array
        ? rawBytes
        : new Uint8Array(rawBytes)
      : new TextEncoder().encode(JSON.stringify(payloadObj))
  const packetLen = 16 + bodyBytes.byteLength
  const out = new Uint8Array(packetLen)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  view.setUint32(0, packetLen, false)
  view.setUint16(4, 16, false)
  view.setUint16(6, protoVer, false)
  view.setUint32(8, op, false)
  view.setUint32(12, seq, false)
  out.set(bodyBytes, 16)
  return out
}

function decodeDanmakuFrame(u8) {
  const bytes = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8.buffer, u8.byteOffset, u8.byteLength)
  if (bytes.byteLength < 16) throw new Error('Danmaku frame too short')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const packetLen = view.getUint32(0, false)
  const headerLen = view.getUint16(4, false)
  const protoVer = view.getUint16(6, false)
  const op = view.getUint32(8, false)
  const seq = view.getUint32(12, false)
  if (packetLen !== bytes.byteLength) {
    throw new Error(`packetLen mismatch: ${packetLen} !== ${bytes.byteLength}`)
  }
  if (headerLen !== 16) throw new Error(`headerLen mismatch: ${headerLen}`)
  const rawBody = bytes.subarray(16)
  const text = new TextDecoder().decode(rawBody)
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { packetLen, headerLen, protoVer, op, seq, rawBody, text, json }
}

function createSandbox(opts = {}) {
  const seen = [], warns = [], logs = [], errors = []
  const page = Object.assign(new EventTarget(), {
    location: { href: opts.href ?? 'https://live.bilibili.com/1000' },
    document: Object.assign(new EventTarget(), { readyState: opts.readyState ?? 'loading' }),
    console: {
      warn: (...args) => warns.push(args.join(' ')),
      log: (...args) => logs.push(args.join(' ')),
      error: (...args) => errors.push(args.join(' ')),
    },
    navigator: Object.create({
      sendBeacon: opts.sendBeacon ?? ((url, data) => {
        seen.push({ channel: 'beacon', url: String(url), data })
        return true
      }),
    }),
    fetch: opts.fetch ?? (async (input, init) => {
      const url = input instanceof Request ? input.url : String(input)
      seen.push({ channel: 'fetch', url, init, input })
      return Response.json({ ok: true })
    }),
    XMLHttpRequest: createFakeXHRFactory(seen),
    WebSocket: createFakeWSFactory(seen),
    Request, Response, Headers, Blob, FormData, URL, URLSearchParams, DOMException,
    TextEncoder, TextDecoder, ArrayBuffer, Uint8Array, DataView, Event, setTimeout, clearTimeout,
  })
  page.self = page.window = page
  const globals = { ...page, unsafeWindow: page, ...opts.globals }
  globals.self = globals.window = globals
  const context = vm.createContext(globals)
  function runScript(code, filename = 'sandbox.js', extra = {}) {
    const script = new vm.Script(code, { filename })
    const saved = Object.getOwnPropertyDescriptors(globals)
    Object.assign(globals, extra)
    try {
      return script.runInContext(context)
    } finally {
      for (const key of Object.keys(extra)) {
        if (saved[key]) Object.defineProperty(globals, key, saved[key])
        else delete globals[key]
      }
    }
  }
  return { sandbox: page, globals, seen, warns, logs, errors, runScript, makeDanmakuFrame }
}

function runInBeLoadFeatureCodeSandbox(code, opts = {}) {
  const sb = opts.sb ?? createSandbox(opts)
  const codeKey = 'BILIBILI_EVOLVED_LOAD_FEATURE_CODE_CODE_KEY_3B63D912__'
  const exportsObj = {}
  const returned = sb.runScript(
    `(function(window, codeKey, exportsObj){
      const injection = new Map([
        [Symbol.unscopables, undefined],
        ['unsafeWindow', window.unsafeWindow],
        ['exports', exportsObj],
        [codeKey, ${JSON.stringify(code)}],
      ]);
      const proxy = new Proxy(Object.create(null), {
        has: () => true,
        get: (_, p) => (injection.has(p) ? injection.get(p) : window[p]),
        set: (_, p, v) => (!injection.has(p) && (window[p] = v), true),
      });
      const fn = Function('window', 'with (window) { return eval(' + codeKey + ') }').bind(undefined, proxy);
      return fn();
    })(window, ${JSON.stringify(codeKey)}, exportsObj)`,
    'load-feature-code-sandbox.js',
    { exportsObj },
  )
  const values = Object.values(exportsObj)
  const exported = values.length > 0 ? values[0] : undefined
  return { ...sb, plugin: exported || returned }
}

module.exports = {
  createSandbox,
  runInBeLoadFeatureCodeSandbox,
  makeDanmakuFrame,
  decodeDanmakuFrame,
}
