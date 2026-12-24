import type { HostLike, InvisibleConfig, InvisibleStats } from './config'
import { isBiliHost } from './rules'

export interface DanmakuHeader {
  packetLen: number
  headerLen: number
  protoVer: number
  operation: number
  seq: number
}

interface ParamStore {
  has: (name: string) => boolean
  get: (name: string) => string | null
  set: (name: string, value: string) => void
}

const WS_AUTH_KEYS = ['roomid', 'group', 'key', 'buvid', 'protover'] as const
const ROOM_KEYS = ['room_id', 'roomid'] as const
const hasOwn = (o: Record<string, unknown>, k: string): boolean =>
  Object.prototype.hasOwnProperty.call(o, k)
const u8Ctor = (h?: HostLike): typeof Uint8Array => h?.Uint8Array || Uint8Array
const viewCtor = (h?: HostLike): typeof DataView => h?.DataView || DataView

export function parseDanmakuHeader(bytes: Uint8Array, host?: HostLike): DanmakuHeader | null {
  const U8 = u8Ctor(host)
  const View = viewCtor(host)
  if ((!(bytes instanceof U8) && !ArrayBuffer.isView(bytes)) || bytes.byteLength < 16) {
    return null
  }
  const v = new View(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const packetLen = v.getUint32(0, false)
  const headerLen = v.getUint16(4, false)
  const protoVer = v.getUint16(6, false)
  const operation = v.getUint32(8, false)
  const seq = v.getUint32(12, false)
  if (headerLen !== 16 || packetLen !== bytes.byteLength) {
    return null
  }
  return { packetLen, headerLen, protoVer, operation, seq }
}

function rewriteStore(store: ParamStore, cfg: InvisibleConfig, allowAuth: boolean): boolean {
  let changed = false
  if (allowAuth && cfg.rewriteRoomAuth && store.has('group')) {
    if (store.get('group') !== '') {
      store.set('group', '')
      changed = true
    }
    if (store.has('uid') && store.get('uid') !== '0') {
      store.set('uid', '0')
      changed = true
    }
  }
  if (cfg.rewriteRoomId && cfg.maskRoomId) {
    for (const k of ROOM_KEYS) {
      if (store.has(k) && store.get(k) !== cfg.maskRoomId) {
        store.set(k, cfg.maskRoomId)
        changed = true
      }
    }
  }
  return changed
}

export function rewritePayloadObject(
  obj: Record<string, unknown>,
  cfg: InvisibleConfig,
  isWs: boolean,
): boolean {
  let changed = false
  const needWsUid = isWs && cfg.anonymizeWsAuth && WS_AUTH_KEYS.some(k => hasOwn(obj, k))
  const needAuth = cfg.rewriteRoomAuth && hasOwn(obj, 'group')
  if ((needWsUid || needAuth) && hasOwn(obj, 'uid') && obj.uid !== 0) {
    obj.uid = 0
    changed = true
  }
  if (needAuth && obj.group !== '') {
    obj.group = ''
    changed = true
  }
  if (cfg.rewriteRoomId && cfg.maskRoomId) {
    for (const k of ROOM_KEYS) {
      if (!hasOwn(obj, k)) {
        continue
      }
      const next = typeof obj[k] === 'number' ? Number(cfg.maskRoomId) : cfg.maskRoomId
      if (obj[k] !== next) {
        obj[k] = next
        changed = true
      }
    }
  }
  return changed
}

export function rewriteUrlParams(
  rawUrl: string,
  cfg: InvisibleConfig,
  baseHref?: string,
  UrlCtor?: typeof URL,
): string {
  if (!cfg.enabled || !cfg.rewriteRoomId || !cfg.maskRoomId) {
    return rawUrl
  }
  if (!isBiliHost(rawUrl, baseHref, UrlCtor)) {
    return rawUrl
  }
  const Ctor = UrlCtor || URL
  try {
    const parsed = baseHref ? new Ctor(rawUrl, baseHref) : new Ctor(rawUrl)
    const store: ParamStore = {
      has: k => parsed.searchParams.has(k),
      get: k => parsed.searchParams.get(k),
      set: (k, v) => parsed.searchParams.set(k, v),
    }
    return rewriteStore(store, cfg, false) ? parsed.toString() : rawUrl
  } catch {
    return rawUrl
  }
}

export function rewriteJsonText(text: string, cfg: InvisibleConfig, isWs: boolean): string | null {
  if (!text || !/^\s*[[{]/.test(text)) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object') {
      return null
    }
    const items = Array.isArray(parsed) ? parsed : [parsed]
    let changed = false
    for (const item of items) {
      if (
        item &&
        typeof item === 'object' &&
        rewritePayloadObject(item as Record<string, unknown>, cfg, isWs)
      ) {
        changed = true
      }
    }
    return changed ? JSON.stringify(parsed) : null
  } catch {
    return null
  }
}

export function rewriteFormText(text: string, cfg: InvisibleConfig, host: HostLike): string | null {
  if (!text || !/^[^=&\s]+=/.test(text)) {
    return null
  }
  const Params = host.URLSearchParams || URLSearchParams
  const params = new Params(text)
  return rewriteStore(params, cfg, true) ? params.toString() : null
}

export function rewriteHttpBody(
  body: unknown,
  rawUrl: string,
  cfg: InvisibleConfig,
  host: HostLike,
): unknown | null {
  const roomOn = Boolean(cfg.rewriteRoomId && cfg.maskRoomId)
  if (!cfg.enabled || (!cfg.rewriteRoomAuth && !roomOn)) {
    return null
  }
  if (!isBiliHost(rawUrl, host.location?.href, host.URL)) {
    return null
  }
  if (typeof body === 'string') {
    return rewriteJsonText(body, cfg, false) ?? rewriteFormText(body, cfg, host)
  }
  const Params = host.URLSearchParams || URLSearchParams
  if (body instanceof Params) {
    return rewriteStore(body, cfg, true) ? body : null
  }
  const Form = host.FormData || FormData
  if (typeof Form !== 'undefined' && body instanceof Form) {
    return rewriteStore(body as unknown as ParamStore, cfg, true) ? body : null
  }
  return null
}

function toBytes(data: unknown, host: HostLike): Uint8Array | null {
  const U8 = u8Ctor(host)
  const Ab = host.ArrayBuffer || ArrayBuffer
  if (ArrayBuffer.isView(data)) {
    return new U8(data.buffer, data.byteOffset, data.byteLength)
  }
  if (data instanceof Ab || data instanceof ArrayBuffer) {
    return new U8(data)
  }
  if (data && typeof data === 'object' && typeof (data as ArrayBuffer).byteLength === 'number') {
    return new U8(data as ArrayBuffer)
  }
  return null
}

function rewriteFrame(
  bytes: Uint8Array,
  cfg: InvisibleConfig,
  stats: InvisibleStats,
  host: HostLike,
  allowUnknownOp: boolean,
): Uint8Array | null {
  const hdr = parseDanmakuHeader(bytes, host)
  if (!hdr) {
    return null
  }
  if (hdr.protoVer === 2 || hdr.protoVer === 3) {
    stats.skippedCompressedWs += 1
    return null
  }
  if (hdr.operation !== 7) {
    if (!allowUnknownOp) {
      stats.skippedNonAuthWs += 1
    }
    return null
  }
  if (hdr.protoVer !== 0 && hdr.protoVer !== 1) {
    return null
  }
  const text = new (host.TextDecoder || TextDecoder)().decode(bytes.subarray(16))
  const next = rewriteJsonText(text, cfg, true)
  if (next === null) {
    return null
  }
  const body = new (host.TextEncoder || TextEncoder)().encode(next)
  const U8 = u8Ctor(host)
  const out = new U8(16 + body.byteLength)
  out.set(bytes.subarray(0, 16), 0)
  out.set(body, 16)
  new (viewCtor(host))(out.buffer).setUint32(0, out.byteLength, false)
  stats.rewrittenWsAuth += 1
  return out
}

export function rewriteWsData(
  data: unknown,
  wsUrl: string,
  cfg: InvisibleConfig,
  stats: InvisibleStats,
  host: HostLike,
): string | Uint8Array | null {
  if (!cfg.enabled || !cfg.anonymizeWsAuth || !isBiliHost(wsUrl, host.location?.href, host.URL)) {
    return null
  }
  if (typeof host.Blob !== 'undefined' && data instanceof host.Blob) {
    return null
  }
  if (typeof data === 'string') {
    const json = rewriteJsonText(data, cfg, true)
    if (json !== null) {
      stats.rewrittenWsAuth += 1
      return json
    }
    if (data.length <= 16) {
      return null
    }
    const bytes = new (u8Ctor(host))(data.length)
    for (let i = 0; i < data.length; i += 1) {
      const code = data.charCodeAt(i)
      if (code > 0xff) {
        return null
      }
      bytes[i] = code
    }
    return rewriteFrame(bytes, cfg, stats, host, true)
  }
  const bytes = toBytes(data, host)
  return bytes ? rewriteFrame(bytes, cfg, stats, host, false) : null
}
