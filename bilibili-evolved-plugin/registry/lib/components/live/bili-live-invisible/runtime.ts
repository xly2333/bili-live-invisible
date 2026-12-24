import type { HostLike, InvisibleConfig, InvisibleStats } from './config'
import { VERSION, createStats, isValidConfigValue, normalizeConfig } from './config'
import type { ChannelContext } from './channels'
import { patchBeacon, patchFetch, patchWebSocket, patchXhr } from './channels'
import type { RuleTier } from './rules'
import { RULES } from './rules'

export interface InvisiblePublicApi {
  version: string
  getConfig: () => InvisibleConfig
  set: (key: keyof InvisibleConfig, value: unknown) => boolean
  getStats: () => InvisibleStats
  rules: Array<{ name: string; tier: RuleTier }>
  reload: (nextConfig?: Partial<InvisibleConfig>) => void
  uninstall: () => void
}

export interface ControllerOptions {
  earlyMark?: boolean
  source?: 'userscript' | 'be-umd' | 'be-plugin' | 'be-component'
}

interface InternalController {
  api: InvisiblePublicApi
  config: InvisibleConfig
  stats: InvisibleStats
  active: boolean
  unpatchers: Array<() => void>
}

const controllers = new WeakMap<object, InternalController>()

export function resolveHostWindow(win?: unknown): HostLike {
  if (win && typeof win === 'object') {
    return win as HostLike
  }
  return typeof globalThis !== 'undefined' ? (globalThis as unknown as HostLike) : {}
}

export function installInvisible(
  win?: unknown,
  initialConfig?: Partial<InvisibleConfig>,
  options?: ControllerOptions,
): InvisiblePublicApi | null {
  const host = resolveHostWindow(win)
  if (options?.earlyMark) {
    host.__BILI_INVISIBLE_EARLY__ = true
  }
  const existing = controllers.get(host)
  if (existing?.active) {
    existing.config = normalizeConfig({ ...existing.config, ...initialConfig })
    host.__BILI_INVISIBLE__ = existing.api
    return existing.api
  }
  const config = normalizeConfig(initialConfig)
  const stats = createStats()
  const unpatchers: Array<() => void> = []
  const controller: InternalController = {
    api: {} as InvisiblePublicApi,
    config,
    stats,
    active: true,
    unpatchers,
  }
  const readyState = host.document?.readyState
  if (
    !options?.earlyMark &&
    config.notifyLateLoad &&
    !host.__BILI_INVISIBLE_EARLY__ &&
    (readyState === 'interactive' || readyState === 'complete')
  ) {
    host.console?.warn?.(
      '[bili-live-invisible] Installed after document ready; early analytics calls may have fired.',
    )
  }
  const ctx: ChannelContext = {
    host,
    getConfig: () => controller.config,
    isActive: () => controller.active,
    stats,
    log: (...args: unknown[]) => {
      if (controller.config.debug) {
        host.console?.log?.('[bili-live-invisible]', ...args)
      }
    },
    recordRule: (name: string) => {
      stats.matchedRules[name] = (stats.matchedRules[name] ?? 0) + 1
    },
  }
  for (const cleanup of [patchFetch(ctx), patchXhr(ctx), patchBeacon(ctx), patchWebSocket(ctx)]) {
    if (cleanup) {
      unpatchers.push(cleanup)
    }
  }
  const api: InvisiblePublicApi = {
    version: VERSION,
    getConfig: () => ({ ...controller.config }),
    set: (key, value) => {
      if (!isValidConfigValue(key, value)) {
        return false
      }
      if (key === 'maskRoomId') {
        controller.config.maskRoomId = value as string
      } else {
        controller.config[key] = value as boolean
      }
      return true
    },
    getStats: () => ({ ...stats, matchedRules: { ...stats.matchedRules } }),
    rules: RULES.map(r => ({ name: r.name, tier: r.tier })),
    reload: nextConfig => {
      controller.config = normalizeConfig({ ...controller.config, ...nextConfig })
    },
    uninstall: () => {
      if (!controller.active) {
        return
      }
      controller.active = false
      while (unpatchers.length > 0) {
        unpatchers.pop()?.()
      }
      controllers.delete(host)
      delete host.__BILI_INVISIBLE__
    },
  }
  controller.api = api
  controllers.set(host, controller)
  host.__BILI_INVISIBLE__ = api
  return api
}

export function reloadInvisible(
  win?: unknown,
  nextConfig?: Partial<InvisibleConfig>,
  options?: ControllerOptions,
): InvisiblePublicApi | null {
  const host = resolveHostWindow(win)
  const existing = controllers.get(host)
  if (existing?.active) {
    existing.api.reload(nextConfig)
    return existing.api
  }
  return installInvisible(host, nextConfig, options)
}

export function uninstallInvisible(win?: unknown): void {
  controllers.get(resolveHostWindow(win))?.api.uninstall()
}
