import type { HostLike, InvisibleConfig, InvisibleStats } from './config'
import {
  rewriteFormText,
  rewriteHttpBody,
  rewriteJsonText,
  rewriteUrlParams,
  rewriteWsData,
} from './protocol'
import { isBiliHost, matchBlockRule, resolveUrl } from './rules'

export interface ChannelContext {
  host: HostLike
  getConfig: () => InvisibleConfig
  isActive: () => boolean
  stats: InvisibleStats
  log: (...args: unknown[]) => void
  recordRule: (name: string) => void
}

type ReqObj = {
  url: string
  method?: string
  headers?: unknown
  body?: BodyInit | null
  signal?: AbortSignal
  clone?: () => { text: () => Promise<string> }
}

type XhrObj = {
  responseType?: string
  onreadystatechange?: ((ev: Event) => void) | null
  onload?: ((ev: Event) => void) | null
  onloadend?: ((ev: Event) => void) | null
  dispatchEvent?: (ev: Event) => boolean
}

type XhrState = {
  rawUrl: string
  timer?: ReturnType<typeof setTimeout>
  aborted?: boolean
  polluted?: boolean
}

const BLOCKED_BODY = '{"code":0}'
const BLOCKED_CT = 'application/json; charset=utf-8'
const BLOCKED_HEADERS = 'content-type: ' + BLOCKED_CT + '\r\n'

const REQ_KEYS = [
  'mode',
  'credentials',
  'cache',
  'redirect',
  'referrer',
  'referrerPolicy',
  'integrity',
  'keepalive',
  'signal',
] as const

const XHR_PROPS = [
  'readyState',
  'status',
  'statusText',
  'response',
  'responseText',
  'responseURL',
  'getResponseHeader',
  'getAllResponseHeaders',
] as const

const baseOf = (c: ChannelContext): string | undefined => c.host.location?.href

export function getHeaderValue(headers: unknown, name: string): string {
  if (headers === null || headers === undefined) {
    return ''
  }
  const target = name.toLowerCase()
  const getter = (headers as { get?: (k: string) => string | null }).get
  if (typeof getter === 'function') {
    return getter.call(headers, name) ?? getter.call(headers, target) ?? ''
  }
  if (Array.isArray(headers)) {
    const hit = headers.find(e => Array.isArray(e) && String(e[0]).toLowerCase() === target)
    return hit ? String(hit[1] ?? '') : ''
  }
  if (typeof headers === 'object') {
    const rec = headers as Record<string, unknown>
    const key = Object.keys(rec).find(k => k.toLowerCase() === target)
    return key ? String(rec[key] ?? '') : ''
  }
  return ''
}

function setProp(o: object, k: string, v: unknown): void {
  try {
    Object.defineProperty(o, k, { configurable: true, writable: true, value: v })
  } catch {
    // ignore read-only host property
  }
}

const setProps = (o: object, kv: Record<string, unknown>): void => {
  for (const k of Object.keys(kv)) {
    setProp(o, k, kv[k])
  }
}

function clearXhrProps(xhr: XhrObj): void {
  const rec = xhr as Record<string, unknown>
  for (const k of XHR_PROPS) {
    try {
      delete rec[k]
    } catch {
      // ignore non-configurable host property
    }
  }
}

function logBlock(
  ctx: ChannelContext,
  key: 'blockedFetch' | 'blockedXhr' | 'blockedBeacon',
  ch: string,
  rule: string,
  url: string,
): void {
  ctx.stats[key] += 1
  ctx.recordRule(rule)
  ctx.log(`blocked ${ch}`, rule, url)
}

function buildReqInit(
  req: ReqObj | undefined,
  init: RequestInit | undefined,
  body: BodyInit | null | undefined,
  ct: string,
  host: HostLike,
): RequestInit & { duplex?: string } {
  const out: Record<string, unknown> = {
    method: init?.method ?? req?.method ?? 'GET',
    headers: init?.headers ?? req?.headers,
  }
  const reqRec = req as Record<string, unknown> | undefined
  const initRec = init as Record<string, unknown> | undefined
  for (const k of REQ_KEYS) {
    const val = initRec?.[k] ?? reqRec?.[k]
    if (val !== undefined) {
      out[k] = val
    }
  }
  if (body !== undefined && body !== null) {
    out.body = body
    const hasReader =
      typeof body === 'object' && typeof (body as ReadableStream).getReader === 'function'
    if ((ct.includes('stream') || hasReader) && typeof host.Request === 'function') {
      out.duplex = 'half'
    }
  }
  return out as RequestInit & { duplex?: string }
}

function rewriteByCt(
  text: string,
  ct: string,
  cfg: InvisibleConfig,
  host: HostLike,
): string | null {
  const lower = ct.toLowerCase()
  if (/^\s*[[{]/.test(text) || lower.includes('application/json')) {
    return rewriteJsonText(text, cfg, false)
  }
  if (lower.includes('application/x-www-form-urlencoded')) {
    return rewriteFormText(text, cfg, host)
  }
  return null
}

export function patchFetch(ctx: ChannelContext): (() => void) | null {
  const origFetch = ctx.host.fetch
  if (typeof origFetch !== 'function') {
    return null
  }
  const callOrig = (input: unknown, init?: RequestInit) =>
    origFetch.call(ctx.host, input as string, init)
  ctx.host.fetch = (async (input: string | URL | ReqObj, init?: RequestInit) => {
    try {
      if (!ctx.isActive()) {
        return await callOrig(input, init)
      }
      const cfg = ctx.getConfig()
      const baseHref = baseOf(ctx)
      const reqCtor = ctx.host.Request
      const isReq =
        typeof reqCtor === 'function'
          ? input instanceof reqCtor
          : typeof input === 'object' && input !== null && 'url' in input
      const reqObj = isReq ? (input as ReqObj) : undefined
      const rawUrl = reqObj ? reqObj.url : String(input)
      const rule = matchBlockRule(rawUrl, cfg, baseHref, ctx.host.URL)
      if (rule) {
        logBlock(ctx, 'blockedFetch', 'fetch', rule.name, rawUrl)
        const Resp = ctx.host.Response || Response
        if (typeof Resp === 'function') {
          return new Resp(BLOCKED_BODY, {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          text: () => Promise.resolve(BLOCKED_BODY),
          json: () => Promise.resolve({ code: 0 }),
        } as Response
      }
      const nextUrl = rewriteUrlParams(rawUrl, cfg, baseHref, ctx.host.URL)
      const urlChanged = nextUrl !== rawUrl
      const hasInitBody = Boolean(
        init && 'body' in init && init.body !== null && init.body !== undefined,
      )
      const ct = getHeaderValue(init?.headers ?? reqObj?.headers, 'content-type')
      let nextBody: BodyInit | null | undefined = hasInitBody
        ? (init?.body as BodyInit)
        : reqObj?.body
      let bodyChanged = false
      let reqText: string | undefined
      const method = (init?.method ?? reqObj?.method ?? 'GET').toUpperCase()
      const canClone =
        isReq &&
        cfg.enabled &&
        (cfg.rewriteRoomAuth || (cfg.rewriteRoomId && cfg.maskRoomId)) &&
        method !== 'GET' &&
        method !== 'HEAD' &&
        typeof reqObj?.clone === 'function' &&
        isBiliHost(rawUrl, baseHref, ctx.host.URL)
      if (hasInitBody && nextBody !== null && nextBody !== undefined) {
        const rewritten = rewriteHttpBody(nextBody, nextUrl, cfg, ctx.host)
        if (rewritten !== null) {
          nextBody = rewritten as BodyInit
          bodyChanged = true
        }
      } else if (canClone && reqObj?.clone) {
        try {
          reqText = await reqObj.clone().text()
          const rewrittenText = rewriteByCt(reqText, ct, cfg, ctx.host)
          if (rewrittenText !== null && rewrittenText !== reqText) {
            nextBody = rewrittenText
            bodyChanged = true
          }
        } catch (err) {
          ctx.log('fetch req', err)
        }
      }
      if (!urlChanged && !bodyChanged) {
        return await callOrig(input, init)
      }
      if (
        isReq &&
        !hasInitBody &&
        urlChanged &&
        !bodyChanged &&
        method !== 'GET' &&
        method !== 'HEAD'
      ) {
        if (reqText === undefined) {
          return await callOrig(input, init)
        }
        nextBody = reqText
      }
      const mergedInit = buildReqInit(reqObj, init, nextBody, ct, ctx.host)
      if (isReq && !hasInitBody && typeof ctx.host.Request === 'function') {
        return await callOrig(new ctx.host.Request(nextUrl, mergedInit), undefined)
      }
      return await callOrig(nextUrl, mergedInit)
    } catch (err) {
      ctx.log('fetch', err)
      return callOrig(input, init)
    }
  }) as HostLike['fetch']
  return () => {
    ctx.host.fetch = origFetch
  }
}

function dispatchXhr(xhr: XhrObj, host: HostLike, type: string): void {
  const Ev = host.Event || Event
  const ev = new Ev(type)
  if (typeof xhr.dispatchEvent === 'function') {
    xhr.dispatchEvent(ev)
    return
  }
  const map: Record<string, ((ev: Event) => void) | null | undefined> = {
    readystatechange: xhr.onreadystatechange,
    load: xhr.onload,
    loadend: xhr.onloadend,
  }
  const fn = map[type]
  if (typeof fn === 'function') {
    fn.call(xhr, ev)
  }
}

function simulateBlockedXhr(
  xhr: XhrObj,
  state: XhrState,
  ctx: ChannelContext,
  baseHref: string | undefined,
): void {
  const host = ctx.host
  const type = xhr.responseType ?? ''
  let response: unknown = BLOCKED_BODY
  if (type === 'json') {
    response = { code: 0 }
  } else if (type === 'document') {
    response = null
  } else if (type === 'arraybuffer') {
    response = new (host.ArrayBuffer || ArrayBuffer)(0)
  } else if (type === 'blob') {
    response = host.Blob
      ? new host.Blob([BLOCKED_BODY], { type: 'application/json' })
      : BLOCKED_BODY
  }
  setProps(xhr, {
    responseURL: resolveUrl(state.rawUrl, baseHref, host.URL),
    getResponseHeader: (n: string) => (n.toLowerCase() === 'content-type' ? BLOCKED_CT : null),
    getAllResponseHeaders: () => BLOCKED_HEADERS,
  })
  state.polluted = true
  if (state.timer !== undefined) {
    clearTimeout(state.timer)
  }
  state.timer = setTimeout(() => {
    state.timer = undefined
    if (state.aborted || !ctx.isActive()) {
      return
    }
    setProps(xhr, { readyState: 2, status: 200, statusText: 'OK' })
    dispatchXhr(xhr, host, 'readystatechange')
    setProp(xhr, 'readyState', 3)
    dispatchXhr(xhr, host, 'readystatechange')
    setProp(xhr, 'readyState', 4)
    setProp(xhr, 'response', response)
    if (type === '' || type === 'text') {
      setProp(xhr, 'responseText', BLOCKED_BODY)
    }
    dispatchXhr(xhr, host, 'readystatechange')
    if (!state.aborted && ctx.isActive()) {
      dispatchXhr(xhr, host, 'load')
      dispatchXhr(xhr, host, 'loadend')
    }
  }, 0)
}

export function patchXhr(ctx: ChannelContext): (() => void) | null {
  const XhrCtor = ctx.host.XMLHttpRequest
  if (typeof XhrCtor !== 'function') {
    return null
  }
  const stateMap = new WeakMap<object, XhrState>()
  const origOpen = XhrCtor.prototype.open
  const origSend = XhrCtor.prototype.send
  const origAbort = XhrCtor.prototype.abort
  XhrCtor.prototype.open = function open(
    this: XhrObj,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ): void {
    const rawUrl = String(url)
    const prev = stateMap.get(this)
    if (prev?.timer !== undefined) {
      clearTimeout(prev.timer)
    }
    if (prev?.polluted) {
      clearXhrProps(this)
    }
    const state: XhrState = { rawUrl, aborted: false, polluted: false }
    stateMap.set(this, state)
    try {
      const nextUrl = ctx.isActive()
        ? rewriteUrlParams(rawUrl, ctx.getConfig(), baseOf(ctx), ctx.host.URL)
        : rawUrl
      origOpen.apply(this, [method, nextUrl, ...rest] as Parameters<typeof origOpen>)
    } catch (err) {
      ctx.log('xhr open', err)
      origOpen.apply(this, [method, url, ...rest] as Parameters<typeof origOpen>)
    }
  }
  XhrCtor.prototype.send = function send(this: XhrObj, body?: unknown): void {
    try {
      if (!ctx.isActive()) {
        origSend.call(this, body)
        return
      }
      const cfg = ctx.getConfig()
      const baseHref = baseOf(ctx)
      const state = stateMap.get(this) ?? { rawUrl: '' }
      state.aborted = false
      stateMap.set(this, state)
      const rule = matchBlockRule(state.rawUrl, cfg, baseHref, ctx.host.URL)
      if (rule) {
        logBlock(ctx, 'blockedXhr', 'xhr', rule.name, state.rawUrl)
        simulateBlockedXhr(this, state, ctx, baseHref)
        return
      }
      const rewritten = rewriteHttpBody(body, state.rawUrl, cfg, ctx.host)
      origSend.call(this, rewritten !== null ? rewritten : body)
    } catch (err) {
      ctx.log('xhr send', err)
      origSend.call(this, body)
    }
  }
  XhrCtor.prototype.abort = function abort(this: XhrObj): void {
    const state = stateMap.get(this)
    if (state) {
      if (state.timer !== undefined) {
        clearTimeout(state.timer)
        state.timer = undefined
      }
      state.aborted = true
      if (state.polluted) {
        clearXhrProps(this)
        state.polluted = false
      }
    }
    try {
      origAbort.call(this)
    } catch {
      // ignore abort before open on host XHR
    }
  }
  return () => {
    XhrCtor.prototype.open = origOpen
    XhrCtor.prototype.send = origSend
    XhrCtor.prototype.abort = origAbort
  }
}

export function patchBeacon(ctx: ChannelContext): (() => void) | null {
  const nav = ctx.host.navigator
  if (!nav || typeof nav.sendBeacon !== 'function') {
    return null
  }
  const origBeacon = nav.sendBeacon
  nav.sendBeacon = (url: string | URL, data?: BodyInit | null): boolean => {
    try {
      if (!ctx.isActive()) {
        return origBeacon.call(nav, url, data)
      }
      const cfg = ctx.getConfig()
      const rawUrl = String(url)
      const baseHref = baseOf(ctx)
      const rule = matchBlockRule(rawUrl, cfg, baseHref, ctx.host.URL)
      if (rule) {
        logBlock(ctx, 'blockedBeacon', 'beacon', rule.name, rawUrl)
        return true
      }
      const nextUrl = rewriteUrlParams(rawUrl, cfg, baseHref, ctx.host.URL)
      const rewritten = rewriteHttpBody(data, nextUrl, cfg, ctx.host)
      return origBeacon.call(nav, nextUrl, (rewritten ?? data) as BodyInit | null)
    } catch (err) {
      ctx.log('beacon', err)
      return origBeacon.call(nav, url, data)
    }
  }
  return () => {
    nav.sendBeacon = origBeacon
  }
}

export function patchWebSocket(ctx: ChannelContext): (() => void) | null {
  const OrigWs = ctx.host.WebSocket
  if (typeof OrigWs !== 'function') {
    return null
  }
  const wsUrls = new WeakMap<object, string>()
  const origProtoSend = OrigWs.prototype.send
  function InvisibleWebSocket(
    this: WebSocket,
    url: string | URL,
    protocols?: string | string[],
  ): WebSocket {
    const resolvedUrl = resolveUrl(String(url), baseOf(ctx), ctx.host.URL)
    const ws = protocols !== undefined ? new OrigWs(url, protocols) : new OrigWs(url)
    wsUrls.set(ws, resolvedUrl)
    return ws
  }
  InvisibleWebSocket.prototype = OrigWs.prototype
  for (const key of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'] as const) {
    setProp(InvisibleWebSocket, key, OrigWs[key])
  }
  OrigWs.prototype.send = function send(
    this: WebSocket,
    data: string | ArrayBufferLike | Blob | ArrayBufferView,
  ): void {
    try {
      if (!ctx.isActive()) {
        origProtoSend.call(this, data)
        return
      }
      const rawWsUrl = String((this as { url?: string }).url || '')
      const wsUrl = wsUrls.get(this) || resolveUrl(rawWsUrl, baseOf(ctx), ctx.host.URL)
      const next = rewriteWsData(data, wsUrl, ctx.getConfig(), ctx.stats, ctx.host)
      origProtoSend.call(this, next ?? data)
    } catch (err) {
      ctx.log('ws', err)
      origProtoSend.call(this, data)
    }
  }
  ctx.host.WebSocket = InvisibleWebSocket as unknown as HostLike['WebSocket']
  return () => {
    ctx.host.WebSocket = OrigWs
    OrigWs.prototype.send = origProtoSend
  }
}
