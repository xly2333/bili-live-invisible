import type { HostLike, InvisibleConfig, InvisibleStats } from './config'
import { isBiliHost } from './rules'

export interface DanmakuHeader {
  packetLen: number
  headerLen: number
  protoVer: number
  operation: number
  seq: number
}

type ParamStore = URLSearchParams | FormData

const WS_AUTH_KEYS = ['roomid', 'group', 'key', 'buvid', 'protover'] as const
const ROOM_KEYS = ['room_id', 'roomid'] as const
const JSON_KEYS = [...ROOM_KEYS, 'group', 'uid'] as const
const hasOwn = (o: Record<string, unknown>, k: string): boolean => Object.hasOwn(o, k)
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
  if (headerLen != 16 || packetLen != bytes.byteLength) {
    return null
  }
  return { packetLen, headerLen, protoVer, operation, seq }
}

function rewriteStore(store: ParamStore, cfg: InvisibleConfig): boolean {
  let changed = false
  function mask(key: string, value: string) {
    const values = store.getAll(key)
    if (values.some(item => item !== value)) {
      store.set(key, value)
      // A multipart file may share the masked text field's name.
      for (const item of values) if (typeof item != 'string') (store as FormData).append(key, item)
      changed = true
    }
  }
  if (cfg.rewriteRoomAuth && store.has('group')) {
    mask('group', '')
    mask('uid', '0')
  }
  if (cfg.rewriteRoomId && cfg.maskRoomId) {
    for (const k of ROOM_KEYS) mask(k, cfg.maskRoomId)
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
  if (!cfg.enabled || (!cfg.rewriteRoomAuth && !(cfg.rewriteRoomId && cfg.maskRoomId))) {
    return rawUrl
  }
  if (!isBiliHost(rawUrl, baseHref, UrlCtor)) {
    return rawUrl
  }
  const Ctor = UrlCtor || URL
  try {
    const parsed = baseHref ? new Ctor(rawUrl, baseHref) : new Ctor(rawUrl)
    return rewriteStore(parsed.searchParams, cfg) ? parsed.toString() : rawUrl
  } catch {
    return rawUrl
  }
}

// undefined = not-matched, null = matched-unchanged, string = matched-rewritten.
// Only the first result permits a different parser to inspect the same text.
type TextResult = string | null | undefined

type JsonPart = [string, number, number]

function stringEnd(text: string, pos: number): number {
  for (let i = pos + 1; i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === '"') return i + 1
  }
  return text.length
}

function skipSpace(text: string, pos: number): number {
  while (text[pos] <= ' ') pos++
  return pos
}

function valueEnd(text: string, pos: number): number {
  while (pos < text.length && !/[,}]/.test(text[pos])) pos++
  return pos
}

function jsonParts(text: string, array: boolean): JsonPart[][] {
  const parts: JsonPart[][] = []
  const target = array ? 2 : 1
  let depth = 0, index = -1
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      const end = stringEnd(text, i)
      let pos = skipSpace(text, end)
      if (depth === target && text[pos] === ':') {
        pos = skipSpace(text, pos + 1)
        const key = text.slice(i + 1, end - 1)
        if (JSON_KEYS.includes(key as typeof JSON_KEYS[number])) {
          const finish = text[pos] === '"' ? stringEnd(text, pos) : valueEnd(text, pos)
          let last = finish
          while (text[last - 1] <= ' ') last--
          parts[index].push([key, pos, last])
          i = finish - 1
          continue
        }
      }
      i = end - 1
    } else if (c === '{' || c === '[') {
      depth++
      if (c === '{' && depth === target) parts[++index] = []
    } else if (c === '}' || c === ']') depth--
  }
  return parts
}

function rewriteJsonText(text: string, cfg: InvisibleConfig, isWs: boolean): TextResult {
  if (!/^\s*[[{]/.test(text)) return
  const core = text.trim()
  let parsed: unknown
  try { parsed = JSON.parse(core) } catch { return }
  const items = (Array.isArray(parsed) ? parsed : [parsed]).filter(item =>
    item && typeof item === 'object' && !Array.isArray(item)) as Record<string, unknown>[]
  const objects = jsonParts(core, Array.isArray(parsed))
  const replacements: [number, number, string][] = []
  for (let i = 0; i < items.length && i < objects.length; i++) {
    const item = items[i], parts = objects[i], old: Record<string, unknown> = {}
    for (const key of JSON_KEYS) if (hasOwn(item, key)) old[key] = item[key]
    if (!rewritePayloadObject(item, cfg, isWs)) continue
    for (const key of JSON_KEYS) if (old[key] !== item[key]) {
      for (let j = parts.length - 1; j >= 0; j--) if (parts[j][0] === key) {
        replacements.push([parts[j][1], parts[j][2], JSON.stringify(item[key])])
        break
      }
    }
  }
  if (!replacements.length) return null
  replacements.sort((a, b) => b[0] - a[0])
  let out = core
  for (const part of replacements) out = out.slice(0, part[0]) + part[2] + out.slice(part[1])
  return text.slice(0, text.length - text.trimStart().length) + out + text.slice(text.trimEnd().length)
}

export function rewriteText(text: string, cfg: InvisibleConfig, host: HostLike, type = ''): TextResult {
  type = type.split(';')[0].trim().toLowerCase()
  const result = rewriteJsonText(text, cfg, false)
  if (result !== undefined || type === 'application/json' || type.endsWith('+json')) return result
  // Unknown text must look like query fields, not prose, a URL or broken JSON.
  if (/[\r\n]/.test(text) || !/^\??(?:[^=&?#{}"<>:]*&)*[^=&?#{}"<>:]*=/.test(text)) return
  const params = new (host.URLSearchParams || URLSearchParams)(text)
  return rewriteStore(params, cfg) ? params.toString() : null
}

export function rewriteHttpBody(
  body: unknown,
  rawUrl: string,
  cfg: InvisibleConfig,
  host: HostLike,
  type?: string,
): string | URLSearchParams | FormData | null {
  const roomOn = cfg.rewriteRoomId && cfg.maskRoomId
  if (!cfg.enabled || (!cfg.rewriteRoomAuth && !roomOn)) {
    return null
  }
  if (!isBiliHost(rawUrl, host.location?.href, host.URL)) {
    return null
  }
  if (typeof body === 'string') {
    return rewriteText(body, cfg, host, type) ?? null
  }
  const Params = host.URLSearchParams || URLSearchParams
  if (body instanceof Params) {
    const copy = new Params(body)
    return rewriteStore(copy, cfg) ? copy : null
  }
  const Form = host.FormData || FormData
  if (typeof Form !== 'undefined' && body instanceof Form) {
    const copy = new Form()
    body.forEach((value, key) => copy.append(key, value))
    return rewriteStore(copy, cfg) ? copy : null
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
    stats.skippedCompressedWs++
    return null
  }
  if (hdr.operation !== 7) {
    if (!allowUnknownOp) {
      stats.skippedNonAuthWs++
    }
    return null
  }
  if (hdr.protoVer !== 0 && hdr.protoVer !== 1) {
    return null
  }
  const text = new (host.TextDecoder || TextDecoder)('utf-8', { fatal: true }).decode(bytes.subarray(16))
  const next = rewriteJsonText(text, cfg, true)
  if (next == null) {
    return null
  }
  const body = new (host.TextEncoder || TextEncoder)().encode(next)
  const U8 = u8Ctor(host)
  const out = new U8(16 + body.byteLength)
  out.set(bytes.subarray(0, 16), 0)
  out.set(body, 16)
  new (viewCtor(host))(out.buffer).setUint32(0, out.byteLength, false)
  stats.rewrittenWsAuth++
  return out
}

export function rewriteWsData(
  data: unknown,
  wsUrl: string,
  cfg: InvisibleConfig,
  stats: InvisibleStats,
  host: HostLike,
): string | Uint8Array | null {
  if (!cfg.enabled || !cfg.anonymizeWsAuth) return null
  const url = new (host.URL || URL)(wsUrl, host.location?.href)
  if (!/^wss?:$/.test(url.protocol) || !/^(?:broadcastlv|broadcast)\.chat\.bilibili\.com$/.test(url.hostname) ||
      url.pathname !== '/sub') return null
  if (typeof host.Blob !== 'undefined' && data instanceof host.Blob) {
    return null
  }
  if (typeof data === 'string') {
    if (/^\s*[[{]/.test(data)) {
      // Unframed messages have no operation code. Require a danmaku endpoint and auth shape.
      const obj = JSON.parse(data)
      if (!obj || !hasOwn(obj, 'uid') || !hasOwn(obj, 'roomid') ||
          !Object.keys(obj).every(k => ['uid', 'platform', 'type', 'clientver', ...WS_AUTH_KEYS].includes(k))) {
        return null
      }
      const next = rewriteJsonText(data, cfg, true)
      if (next == null) return null
      stats.rewrittenWsAuth++
      return next
    }
    if (data.length <= 16) {
      return null
    }
    const bytes = new (u8Ctor(host))(data.length)
    for (let i = 0; i < data.length; i++) {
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
