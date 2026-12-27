import type { HostLike, InvisibleConfig, InvisibleStats } from './config'
import { VERSION, createStats, isValidConfigValue, normalizeConfig } from './config'
import type { ChannelContext } from './channels'
import { drain, patchBeacon, patchWebSocket, replace } from './channels'
import { patchFetch } from './fetch'
import { patchXhr } from './xhr'
import type { RuleTier } from './rules'
import { RULES } from './rules'

export interface InvisiblePublicApi {
  readonly version: string
  readonly legacyConflict: boolean
  getConfig: () => Readonly<InvisibleConfig>
  set: (key: keyof InvisibleConfig, value: unknown) => boolean
  setConfig: (next: Partial<InvisibleConfig>) => boolean
  getStats: () => Readonly<InvisibleStats>
  readonly rules: readonly Readonly<{ name: string; tier: RuleTier }>[]
  reload: (next?: Partial<InvisibleConfig>) => void
  uninstall: () => void
}

export type Source = 'userscript' | 'be-umd' | 'be-plugin' | 'be-component'
export interface Installation {
  api: InvisiblePublicApi
  uninstall: () => void
}

const shared = Symbol.for('bili-live-invisible.controller.v3')
const publicKey = '__BILI_INVISIBLE__'
const standalone = Symbol.for('bili-live-invisible.userscript.v3')

// Same room prefix as BE 2.12 liveUrls. Userscript match patterns cannot express digits.
export function inLiveRoom(host: HostLike): boolean {
  return /^https:\/\/live\.bilibili\.com\/(?:blanc\/)?\d+/.test(host.location?.href ?? '')
}

export function installInvisible(host: HostLike, source: Source): Installation | undefined {
  if (!inLiveRoom(host)) return
  function warn(message = '直播隐身控制器冲突，请移除旧版独立脚本和旧插件并刷新页面。') {
    try { host.console?.warn?.(message) } catch { /* Host logging is optional. */ }
  }
  const desc = Object.getOwnPropertyDescriptor(host, shared)
  const published = Object.getOwnPropertyDescriptor(host, publicKey)?.value
  const existing = desc ? desc.value : published && Object.getOwnPropertyDescriptor(published, shared)?.value
  if (desc || existing) {
    try {
      if (existing?.version === VERSION && existing.active === true &&
          typeof existing.acquire === 'function') {
        const handle = existing.acquire(source, host)
        if (handle?.api && typeof handle.uninstall === 'function') return handle
        warn()
        return
      }
      if (desc?.configurable && existing?.active === false) {
        Reflect.deleteProperty(host, shared)
      } else {
        warn()
        return
      }
    } catch {
      warn()
      return
    }
  }

  const legacyConflict = ['__BILI_INVISIBLE__', '__BILI_INVISIBLE_EARLY__',
    '__BILI_INVISIBLE_INSTALLED__', 'biliLiveInvisible'].some(key =>
    Boolean(Object.getOwnPropertyDescriptor(host, key)?.value))
  if (legacyConflict) {
    warn()
    if (Object.getOwnPropertyDescriptor(host, '__BILI_INVISIBLE__')?.configurable === false ||
        Object.getOwnPropertyDescriptor(host, '__BILI_INVISIBLE_EARLY__')?.configurable === false) return
  }

  const consumers = new Set<symbol>()
  let active = false
  const marker: Pick<ChannelContext, 'undo'> = { undo: [] }
  let hadStandalone = false
  let config = normalizeConfig()
  const stats = createStats()
  const ctx: ChannelContext = {
    host, stats, undo: [],
    enabled: () => active && config.enabled && inLiveRoom(host),
    inRoom: () => active && inLiveRoom(host),
    getConfig: () => config,
  }

  function setConfig(next: Partial<InvisibleConfig>): boolean {
    if (!active || !next || typeof next !== 'object') return false
    const values = { ...config }
    for (const key of Reflect.ownKeys(next)) {
      if (typeof key !== 'string' || !Object.hasOwn(values, key)) return false
      const value = Object.getOwnPropertyDescriptor(next, key)?.value
      if (!isValidConfigValue(key as keyof InvisibleConfig, value)) return false
      Reflect.set(values, key, value)
    }
    config = values
    return true
  }

  function release(id: symbol) {
    if (!consumers.delete(id)) return
    if (id === standalone) drain(marker.undo)
    if (consumers.size) return
    active = false
    drain(ctx.undo)
  }

  const controller = Object.freeze({ version: VERSION, get active() { return active }, acquire })
  const api = Object.freeze<InvisiblePublicApi & { [shared]: typeof controller }>({
    [shared]: controller,
    version: VERSION,
    legacyConflict,
    getConfig: () => Object.freeze({ ...config }),
    getStats: () => Object.freeze({ ...stats, matchedRules: Object.freeze({ ...stats.matchedRules }) }),
    rules: Object.freeze(RULES.map(({ name, tier }) => Object.freeze({ name, tier }))),
    set: (key, value) => isValidConfigValue(key, value) && setConfig({ [key]: value }),
    setConfig,
    reload: next => {
      if (active) restore()
      if (next) setConfig(next)
    },
    uninstall: () => {
      if (hadStandalone) release(standalone)
      else if (consumers.size === 1) consumers.forEach(release)
    },
  })

  function restore() {
    if (!Object.hasOwn(host, shared)) replace(ctx, host, shared, controller, true)
    if (!Object.hasOwn(host, publicKey)) replace(ctx, host, publicKey, api, true)
  }

  function acquire(kind: Source, page = host): Installation | undefined {
    if (!active || page !== host) return
    restore()
    const id = kind === 'userscript' ? standalone : Symbol(kind)
    if (id === standalone && !consumers.has(id)) {
      replace(marker, host, '__BILI_INVISIBLE_EARLY__', true, true)
      hadStandalone = true
    }
    consumers.add(id)
    return { api, uninstall: () => release(id) }
  }

  try {
    patchFetch(ctx)
    patchXhr(ctx)
    patchBeacon(ctx)
    patchWebSocket(ctx)
    replace(ctx, host, shared, controller, true)
    replace(ctx, host, publicKey, api, true)
    active = true
    const handle = acquire(source)
    if (!hadStandalone && config.notifyLateLoad && ['interactive', 'complete'].includes(host.document?.readyState ?? '')) {
      warn('[bili-live-invisible] Installed after document ready. Early calls may have fired.')
    }
    return handle
  } catch (error) {
    active = false
    drain(marker.undo)
    drain(ctx.undo)
    throw error
  }
}
