import type { HostLike, InvisibleConfig, InvisibleStats } from './config'
import { rewriteHttpBody, rewriteUrlParams, rewriteWsData } from './protocol'
import { matchBlockRule } from './rules'

export interface ChannelContext {
  host: HostLike
  getConfig: () => InvisibleConfig
  enabled: () => boolean
  inRoom: () => boolean
  stats: InvisibleStats
  undo: Array<() => void>
}

export const BLOCKED_BODY = '{"code":0}'

export function drain(stack: ChannelContext['undo']): void {
  while (stack.length) {
    try {
      stack.pop()?.()
    } catch {
      // A hostile setter must not strand the remaining hooks.
    }
  }
}

function owns(target: object, key: PropertyKey, desc?: PropertyDescriptor): boolean {
  const now = Object.getOwnPropertyDescriptor(target, key)
  if (!now || !desc) return now === desc
  return now.value === desc.value && now.get === desc.get && now.set === desc.set &&
    now.enumerable === desc.enumerable && now.writable === desc.writable &&
    now.configurable === desc.configurable
}

// Register each individual mutation, including partial channel installs.
export function replace(
  ctx: Pick<ChannelContext, 'undo'>, target: object, key: PropertyKey, value: unknown, hidden = false,
): void {
  const before = Object.getOwnPropertyDescriptor(target, key)
  const original = hidden ? undefined : Reflect.get(target, key)
  try {
    if (hidden) Object.defineProperty(target, key, { configurable: true, value })
    else if (!Reflect.set(target, key, value)) throw new TypeError('Cannot install hook')
  } finally {
    // A setter may publish the replacement and then throw.
    const installed = Object.getOwnPropertyDescriptor(target, key)
    ctx.undo.push(() => {
      if (!owns(target, key, installed) || Reflect.get(target, key) !== value) return
      try {
        if (!hidden && (!installed || installed.set)) Reflect.set(target, key, original)
      } finally {
        if (before) Object.defineProperty(target, key, before)
        else Reflect.deleteProperty(target, key)
      }
    })
  }
  if (Reflect.get(target, key) !== value) throw new TypeError('Hook rejected')
}

export function blocked(ctx: ChannelContext, url: string) {
  return matchBlockRule(url, ctx.getConfig(), ctx.host.location?.href, ctx.host.URL)
}

export function record(
  ctx: ChannelContext, key: 'blockedFetch' | 'blockedBeacon' | 'blockedXhr', name: string,
): void {
  ctx.stats[key]++
  const hits = ctx.stats.matchedRules
  hits[name] = (hits[name] ?? 0) + 1
  if (ctx.getConfig().debug) {
    try {
      ctx.host.console?.log?.('[bili-live-invisible]', key, name)
    } catch {
      // Logging must not alter transport decisions.
    }
  }
}

export function patchBeacon(ctx: ChannelContext): void {
  const { host } = ctx
  const nav = host.navigator
  const send = nav?.sendBeacon
  if (!nav || !send) return
  const wrapped: Navigator['sendBeacon'] = function (this: Navigator | undefined, ...args) {
    let next = args
    if (ctx.enabled()) {
      try {
        const raw = String(args[0])
        const rule = blocked(ctx, raw)
        if (rule) {
          record(ctx, 'blockedBeacon', rule.name)
          return true
        }
        const cfg = ctx.getConfig()
        const url = rewriteUrlParams(raw, cfg, host.location?.href, host.URL)
        const data = rewriteHttpBody(args[1], url, cfg, host)
        if (url !== raw || data !== null) next = [url, data ?? args[1]]
      } catch {
        // Keep the untouched argument list.
      }
    }
    return send.apply(this === undefined ? nav : this, next)
  }
  replace(ctx, nav, 'sendBeacon', wrapped)
}

export function patchWebSocket(ctx: ChannelContext): void {
  const { host } = ctx
  const Ws = host.WebSocket
  if (!Ws) return
  const send = Ws.prototype.send
  replace(ctx, Ws.prototype, 'send', function (this: WebSocket, ...args: Parameters<typeof send>) {
    if (ctx.enabled()) {
      try {
        args[0] = rewriteWsData(args[0], this.url, ctx.getConfig(), ctx.stats, host) ?? args[0]
      } catch {
        // Malformed payloads pass through.
      }
    }
    return send.apply(this, args)
  })
  // Forward new.target, static properties and the native prototype. The instance owns its URL.
  replace(ctx, host, 'WebSocket', new Proxy(Ws, {}))
}
