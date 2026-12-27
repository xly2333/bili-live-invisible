import { inLiveRoom, installInvisible } from './runtime'
import type { Installation } from './runtime'

let handle: Installation | undefined

export function installBiliLiveInvisible(): void {
  if (!inLiveRoom(unsafeWindow)) return uninstallBiliLiveInvisible()
  if (handle) {
    handle.api.reload()
    const shared = Symbol.for('bili-live-invisible.controller.v3')
    const current = Object.getOwnPropertyDescriptor(unsafeWindow, shared)?.value
    if (current && current === Object.getOwnPropertyDescriptor(handle.api, shared)?.value) return
    uninstallBiliLiveInvisible()
  }
  handle = installInvisible(unsafeWindow, 'be-component')
}

export function reloadBiliLiveInvisible(): void {
  installBiliLiveInvisible()
}

export function uninstallBiliLiveInvisible(): void {
  handle?.uninstall()
  handle = undefined
}
