export interface InvisibleConfig {
  enabled: boolean
  blockAnalytics: boolean
  blockHighRisk: boolean
  anonymizeWsAuth: boolean
  rewriteRoomAuth: boolean
  rewriteRoomId: boolean
  maskRoomId: string
  debug: boolean
  notifyLateLoad: boolean
}

export interface InvisibleStats {
  blockedFetch: number
  blockedXhr: number
  blockedBeacon: number
  rewrittenWsAuth: number
  skippedCompressedWs: number
  skippedNonAuthWs: number
  matchedRules: Record<string, number>
}

export interface HostLike {
  location?: { href?: string }
  document?: { readyState?: string }
  console?: { warn?: (...args: unknown[]) => void; log?: (...args: unknown[]) => void }
  Event?: typeof Event
  DOMException?: typeof DOMException
  fetch?: typeof fetch
  XMLHttpRequest?: typeof XMLHttpRequest
  navigator?: { sendBeacon?: Navigator['sendBeacon'] }
  WebSocket?: typeof WebSocket
  Request?: typeof Request
  Response?: typeof Response
  Headers?: typeof Headers
  Blob?: typeof Blob
  URL?: typeof URL
  URLSearchParams?: typeof URLSearchParams
  FormData?: typeof FormData
  TextDecoder?: typeof TextDecoder
  TextEncoder?: typeof TextEncoder
  ArrayBuffer?: typeof ArrayBuffer
  Uint8Array?: typeof Uint8Array
  DataView?: typeof DataView
  __BILI_INVISIBLE__?: unknown
  __BILI_INVISIBLE_EARLY__?: boolean
}

export const VERSION = '3.0.2'

export const DEFAULT_CONFIG: Readonly<InvisibleConfig> = Object.freeze({
  enabled: true,
  blockAnalytics: true,
  blockHighRisk: false,
  anonymizeWsAuth: true,
  rewriteRoomAuth: false,
  rewriteRoomId: false,
  maskRoomId: '',
  debug: false,
  notifyLateLoad: true,
})

const MASK_ROOM_RE = /^\d{1,16}$/

export function isValidConfigValue(key: keyof InvisibleConfig, value: unknown): boolean {
  if (typeof key !== 'string' || !Object.hasOwn(DEFAULT_CONFIG, key)) return false
  if (key === 'maskRoomId') {
    return typeof value === 'string' && (value === '' || (MASK_ROOM_RE.test(value) && Number.isSafeInteger(Number(value))))
  }
  return typeof value === 'boolean'
}

export function normalizeConfig(input?: Partial<InvisibleConfig>): InvisibleConfig {
  const base: InvisibleConfig = { ...DEFAULT_CONFIG }
  if (!input || typeof input !== 'object') {
    return base
  }
  for (const key of Object.keys(DEFAULT_CONFIG) as Array<keyof InvisibleConfig>) {
    const val = Object.getOwnPropertyDescriptor(input, key)?.value
    if (isValidConfigValue(key, val)) {
      if (key === 'maskRoomId') {
        base.maskRoomId = val as string
      } else {
        base[key] = val as boolean
      }
    }
  }
  return base
}

export function createStats(): InvisibleStats {
  return {
    blockedFetch: 0,
    blockedXhr: 0,
    blockedBeacon: 0,
    rewrittenWsAuth: 0,
    skippedCompressedWs: 0,
    skippedNonAuthWs: 0,
    matchedRules: {},
  }
}
