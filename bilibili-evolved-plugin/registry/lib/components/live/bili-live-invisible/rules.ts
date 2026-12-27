import type { InvisibleConfig } from './config'

export type RuleTier = 'analytics' | 'high-risk'

export interface BlockRule {
  name: string
  tier: RuleTier
  host: RegExp
  path: RegExp
}

const live = /^(?:api\.)?live\.bilibili\.com$/i
const api = /^api\.live\.bilibili\.com$/i
const asset = /\.(?:m?js|map|css|woff2?|ttf|otf|eot|svg|png|jpe?g|gif|webp|avif|ico|mp4|m4s|wasm)$/i

function rule(name: string, host: RegExp, path = /^\//, tier: RuleTier = 'analytics'): BlockRule {
  return { name, host, path, tier }
}

export const RULES: readonly BlockRule[] = Object.freeze([
  rule('bili-data-log', /^data\.bilibili\.com$/i),
  rule('bilivideo-data-log', /^data\.bilivideo\.com$/i),
  rule('live-trace', /^live-trace\.bilibili\.com$/i),
  rule('tracker-conf', live, /^\/xlive\/open-interface\/v2\/tracker\//i),
  rule('room-entry-action', api, /^\/xlive\/web-room\/v1\/index\/roomEntryAction(?:\/|$)/i),
  rule('rum-collect', /^rumt-zh\.com$/i, /^\/collect\//i),
  rule('hdslb-log', /(?:^|\.)hdslb\.com$/i, /\/log\//i),
  rule('x-report-beacon', api, /^\/xlive\/rdata-interface\/v1\/(?:[^/]+\/)*report(?:\/|$)/i, 'high-risk'),
  rule('msg-report', live, /\/(?:web-)?msg-report(?:\/|$)/i, 'high-risk'),
  rule('heartbeat-http', api, /\/(?:heart[_-]?beat|userOnlineHeart)(?:\/|$)/i, 'high-risk'),
])

function parse(raw: string, base?: string, Ctor = URL): URL | undefined {
  try {
    return raw ? new Ctor(raw, base) : undefined
  } catch {
    return undefined
  }
}

export function resolveUrl(raw: string, base?: string, Ctor?: typeof URL): string {
  return parse(raw, base, Ctor)?.href ?? raw
}

export function isBiliHost(raw: string, base?: string, Ctor?: typeof URL): boolean {
  const url = parse(raw, base, Ctor)
  return !!url && /^https?:$/.test(url.protocol) &&
    /(?:^|\.)(?:bilibili|bilivideo)\.com$/i.test(url.hostname)
}

export function matchBlockRule(
  raw: string,
  config: InvisibleConfig,
  base?: string,
  Ctor?: typeof URL,
): BlockRule | undefined {
  if (!config.enabled) return
  const url = parse(raw, base, Ctor)
  if (!url || !/^https?:$/.test(url.protocol) || asset.test(url.pathname)) return
  return RULES.find(item =>
    (item.tier === 'analytics' ? config.blockAnalytics : config.blockHighRisk) &&
    item.host.test(url.hostname) && item.path.test(url.pathname))
}
