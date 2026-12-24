'use strict'

const vm = require('node:vm')

class FakeHeaders {
  constructor(init) {
    this._map = new Map()
    if (!init) return
    if (init instanceof FakeHeaders) {
      for (const [k, v] of init._map.entries()) this._map.set(k, v)
      return
    }
    if (Array.isArray(init)) {
      for (const entry of init) {
        if (Array.isArray(entry) && entry.length >= 2) this.set(entry[0], entry[1])
      }
      return
    }
    if (typeof init === 'object') {
      for (const k of Object.keys(init)) this.set(k, init[k])
    }
  }
  _key(name) {
    return String(name).toLowerCase()
  }
  set(name, value) {
    this._map.set(this._key(name), String(value))
  }
  get(name) {
    const v = this._map.get(this._key(name))
    return v === undefined ? null : v
  }
  has(name) {
    return this._map.has(this._key(name))
  }
}

class FakeBlob {
  constructor(parts = [], opts = {}) {
    this.parts = Array.isArray(parts) ? parts.slice() : [parts]
    this.type = opts && opts.type ? String(opts.type) : ''
  }
}

class FakeFormData {
  constructor() {
    this._map = new Map()
  }
  has(k) {
    return this._map.has(String(k))
  }
  get(k) {
    const v = this._map.get(String(k))
    return v === undefined ? null : v
  }
  set(k, v) {
    this._map.set(String(k), String(v))
  }
}

class FakeResponse {
  constructor(body = '', init = {}) {
    this.body = body
    this.status = init && init.status !== undefined ? init.status : 200
    this.statusText = this.status === 200 ? 'OK' : ''
    this.ok = this.status >= 200 && this.status < 300
    this.headers = new FakeHeaders(init && init.headers)
  }
  async text() {
    if (this.body == null) return ''
    return typeof this.body === 'string' ? this.body : String(this.body)
  }
  async json() {
    return JSON.parse(await this.text())
  }
  clone() {
    return new FakeResponse(this.body, { status: this.status, headers: new FakeHeaders(this.headers) })
  }
}

class FakeRequest {
  constructor(input, init = {}) {
    const isObj = input && typeof input === 'object' && 'url' in input
    this.url = isObj ? String(input.url) : String(input)
    const srcHeaders = init.headers !== undefined ? init.headers : isObj ? input.headers : undefined
    this.headers =
      srcHeaders instanceof FakeHeaders ? new FakeHeaders(srcHeaders) : new FakeHeaders(srcHeaders)
    this._rawHeaders = srcHeaders
    this.method = init.method || (isObj && input.method) || 'GET'
    this.body = init.body !== undefined ? init.body : isObj ? input.body : null
    this.mode = init.mode !== undefined ? init.mode : isObj ? input.mode : undefined
    this.credentials =
      init.credentials !== undefined ? init.credentials : isObj ? input.credentials : undefined
    this.cache = init.cache !== undefined ? init.cache : isObj ? input.cache : undefined
    this.redirect = init.redirect !== undefined ? init.redirect : isObj ? input.redirect : undefined
    this.referrer = init.referrer !== undefined ? init.referrer : isObj ? input.referrer : undefined
    this.referrerPolicy =
      init.referrerPolicy !== undefined
        ? init.referrerPolicy
        : isObj
          ? input.referrerPolicy
          : undefined
    this.integrity =
      init.integrity !== undefined ? init.integrity : isObj ? input.integrity : undefined
    this.keepalive =
      init.keepalive !== undefined ? init.keepalive : isObj ? input.keepalive : undefined
    this.signal = init.signal !== undefined ? init.signal : isObj ? input.signal : undefined
    this.duplex = init.duplex !== undefined ? init.duplex : isObj ? input.duplex : undefined
  }
  clone() {
    return new FakeRequest(this.url, {
      method: this.method,
      headers: this._rawHeaders instanceof FakeHeaders ? this.headers : this._rawHeaders,
      body: this.body,
      mode: this.mode,
      credentials: this.credentials,
      cache: this.cache,
      redirect: this.redirect,
      referrer: this.referrer,
      referrerPolicy: this.referrerPolicy,
      integrity: this.integrity,
      keepalive: this.keepalive,
      signal: this.signal,
      duplex: this.duplex,
    })
  }
  async text() {
    if (this.body == null) return ''
    if (typeof this.body === 'string') return this.body
    if (this.body instanceof URLSearchParams) return this.body.toString()
    if (ArrayBuffer.isView(this.body) || this.body instanceof ArrayBuffer) {
      throw new TypeError('Binary body cannot be read as text')
    }
    if (this.body && typeof this.body.getReader === 'function') {
      if (this.body.locked) throw new TypeError('ReadableStream is locked')
      const reader = this.body.getReader()
      const chunks = []
      const dec = new TextDecoder()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(typeof value === 'string' ? value : dec.decode(value, { stream: true }))
      }
      chunks.push(dec.decode())
      return chunks.join('')
    }
    return String(this.body)
  }
}

class FakeEvent {
  constructor(type) {
    this.type = String(type)
    this.target = null
    this.currentTarget = null
  }
}

function createFakeXHRFactory(seen) {
  return class FakeXHR {
    constructor() {
      this.readyState = 0
      this.responseType = ''
      this._method = ''
      this._url = ''
      this._rest = []
      this._body = undefined
      this._events = []
      this._listeners = new Map()
      this.onreadystatechange = null
      this.onload = null
      this.onloadend = null
      this.onabort = null
    }
    get status() {
      return 0
    }
    get statusText() {
      return ''
    }
    get response() {
      return null
    }
    get responseText() {
      return ''
    }
    get responseURL() {
      return ''
    }
    getResponseHeader() {
      return null
    }
    getAllResponseHeaders() {
      return ''
    }
    open(method, url, ...rest) {
      this._method = String(method)
      this._url = String(url)
      this._rest = rest
      this.readyState = 1
      this._body = undefined
      delete this.status
      delete this.statusText
      delete this.response
      delete this.responseText
      delete this.responseURL
      delete this.getResponseHeader
      delete this.getAllResponseHeaders
      seen.push({ channel: 'xhr-open', method: this._method, url: this._url })
    }
    send(body) {
      this._body = body
      seen.push({ channel: 'xhr-send', url: this._url, body })
    }
    abort() {
      this.readyState = 0
      this._body = undefined
      delete this.status
      delete this.statusText
      delete this.response
      delete this.responseText
      delete this.responseURL
      delete this.getResponseHeader
      delete this.getAllResponseHeaders
      this.dispatchEvent(new FakeEvent('abort'))
    }
    addEventListener(type, fn) {
      const k = String(type)
      if (!this._listeners.has(k)) this._listeners.set(k, [])
      this._listeners.get(k).push(fn)
    }
    dispatchEvent(ev) {
      const type = ev && ev.type ? String(ev.type) : ''
      ev.target = this
      ev.currentTarget = this
      this._events.push({ type, readyState: this.readyState })
      const list = this._listeners.get(type) || []
      for (const fn of list.slice()) fn.call(this, ev)
      const handler = this['on' + type]
      if (typeof handler === 'function') handler.call(this, ev)
      return true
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
  const seen = []
  const warns = []
  const logs = []
  const errors = []
  const readyState = opts.readyState !== undefined ? opts.readyState : 'loading'
  const href = opts.href || 'https://live.bilibili.com/1000'
  const useUnsafeWindow = Boolean(opts.useUnsafeWindow)
  const includeGlobalThis = opts.includeGlobalThis !== false

  const FakeXHR = createFakeXHRFactory(seen)
  const FakeWS = createFakeWSFactory(seen)

  const origFetch =
    opts.fetch ||
    (async (input, init) => {
      const url = typeof input === 'object' && input && 'url' in input ? input.url : String(input)
      seen.push({ channel: 'fetch', url, init, input })
      return new FakeResponse('{"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json' } })
    })

  const origBeacon =
    opts.sendBeacon ||
    ((url, data) => {
      seen.push({ channel: 'beacon', url: String(url), data })
      return true
    })

  const sandbox = {
    location: { href },
    document: { readyState },
    console: {
      warn: (...args) => warns.push(args.map(String).join(' ')),
      log: (...args) => logs.push(args.map(String).join(' ')),
      error: (...args) => errors.push(args.map(String).join(' ')),
    },
    navigator: { sendBeacon: origBeacon },
    fetch: origFetch,
    XMLHttpRequest: FakeXHR,
    WebSocket: FakeWS,
    Request: FakeRequest,
    Response: FakeResponse,
    Headers: FakeHeaders,
    Blob: FakeBlob,
    FormData: FakeFormData,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    ArrayBuffer,
    Uint8Array,
    DataView,
    Event: FakeEvent,
    setTimeout,
    clearTimeout,
    Object,
    Array,
    Map,
    Set,
    WeakMap,
    JSON,
    Promise,
    Error,
    TypeError,
    Number,
    String,
    Boolean,
    RegExp,
    Symbol,
    Math,
    Date,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
  }

  sandbox.window = sandbox
  sandbox.self = sandbox
  if (includeGlobalThis) sandbox.globalThis = sandbox
  if (useUnsafeWindow) sandbox.unsafeWindow = sandbox
  if (opts.componentsTags) sandbox.componentsTags = opts.componentsTags

  const context = vm.createContext(sandbox)

  function runScript(code, filename = 'sandbox.js', extraGlobals = null) {
    const script = new vm.Script(code, { filename })
    if (!extraGlobals) return script.runInContext(context)
    const keys = Object.keys(extraGlobals)
    const prev = {}
    for (const k of keys) {
      prev[k] = Object.prototype.hasOwnProperty.call(context, k) ? context[k] : undefined
      context[k] = extraGlobals[k]
    }
    try {
      return script.runInContext(context)
    } finally {
      for (const k of keys) {
        if (prev[k] === undefined) delete context[k]
        else context[k] = prev[k]
      }
    }
  }

  return { sandbox, seen, warns, logs, errors, runScript, makeDanmakuFrame }
}

function runInBeLoadFeatureCodeSandbox(code, opts = {}) {
  const sb = createSandbox({ useUnsafeWindow: true, ...opts })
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
  FakeHeaders,
  FakeRequest,
  FakeResponse,
  FakeFormData,
  FakeBlob,
}
