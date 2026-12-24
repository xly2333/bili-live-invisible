import type { InvisibleConfig } from './config'

export type RuleTier = 'analytics' | 'high-risk'

export interface BlockRule {
  name: string
  tier: RuleTier
  test: (u: string) => boolean
}

export const BILI_HOST_RE = /(^|\.)bilibili\.com$|(^|\.)bilivideo\.com$/i

export const STATIC_ASSET_RE =
  /\.(?:js|css|woff2?|ttf|otf|eot|svg|png|jpe?g|gif|webp|avif|ico|mp4|m4s|wasm)(?:[?#]|$)/i

const rule = (name: string, tier: RuleTier, re: RegExp, deny?: RegExp): BlockRule => ({
  name,
  tier,
  test: u => re.test(u) && (!deny || !deny.test(u)),
})

export const RULES: readonly BlockRule[] = Object.freeze([
  rule('bili-data-log', 'analytics', /^https?:\/\/data\.bilibili\.com\//i),
  rule('bilivideo-data-log', 'analytics', /^https?:\/\/data\.bilivideo\.com\//i),
  rule('live-trace', 'analytics', /^https?:\/\/live-trace\.bilibili\.com\//i),
  rule(
    'tracker-conf',
    'analytics',
    /^https?:\/\/(?:api\.live|live)\.bilibili\.com\/xlive\/open-interface\/v2\/tracker\//i,
  ),
  rule('rum-collect', 'analytics', /^https?:\/\/rumt-zh\.com\/collect\//i),
  rule(
    'hdslb-log',
    'analytics',
    /^https?:\/\/[^/]*hdslb\.com\/(?:[^?#]*\/)?log\//i,
    STATIC_ASSET_RE,
  ),
  rule(
    'x-report-beacon',
    'high-risk',
    /^https?:\/\/api\.live\.bilibili\.com\/xlive\/rdata-interface\/v1\/.*report/i,
  ),
  rule(
    'msg-report',
    'high-risk',
    /^https?:\/\/(?:api\.live|live)\.bilibili\.com\/.*\/(?:web-)?msg-report(?:[/?#]|$)/i,
  ),
  rule(
    'heartbeat-http',
    'high-risk',
    /^https?:\/\/api\.live\.bilibili\.com\/.*\/(?:heart[_-]?beat|userOnlineHeart)(?:[/?#]|$)/i,
  ),
])

function extractHostname(rawUrl: string, baseHref?: string, UrlCtor?: typeof URL): string {
  if (!rawUrl) {
    return ''
  }
  const Ctor = UrlCtor || URL
  try {
    const parsed = baseHref ? new Ctor(rawUrl, baseHref) : new Ctor(rawUrl)
    return parsed.hostname.toLowerCase()
  } catch {
    const match = /^wss?:\/\/([^/?#]+)|^https?:\/\/([^/?#]+)/i.exec(rawUrl)
    const hostPort = match ? match[1] || match[2] || '' : ''
    return hostPort.replace(/:\d+$/, '').toLowerCase()
  }
}

export function resolveUrl(rawUrl: string, baseHref?: string, UrlCtor?: typeof URL): string {
  if (!rawUrl) {
    return ''
  }
  const Ctor = UrlCtor || URL
  try {
    return baseHref ? new Ctor(rawUrl, baseHref).href : new Ctor(rawUrl).href
  } catch {
    return rawUrl
  }
}

export function isBiliHost(rawUrl: string, baseHref?: string, UrlCtor?: typeof URL): boolean {
  const hostname = extractHostname(rawUrl, baseHref, UrlCtor)
  return hostname ? BILI_HOST_RE.test(hostname) : false
}

export function matchBlockRule(
  rawUrl: string,
  config: InvisibleConfig,
  baseHref?: string,
  UrlCtor?: typeof URL,
): BlockRule | undefined {
  if (!config.enabled || (!config.blockAnalytics && !config.blockHighRisk)) {
    return undefined
  }
  const resolved = resolveUrl(rawUrl, baseHref, UrlCtor)
  for (const item of RULES) {
    if (item.tier === 'analytics' && !config.blockAnalytics) {
      continue
    }
    if (item.tier === 'high-risk' && !config.blockHighRisk) {
      continue
    }
    if (item.test(resolved) || item.test(rawUrl)) {
      return item
    }
  }
  return undefined
}
