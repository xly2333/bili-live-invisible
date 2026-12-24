import { installInvisible, reloadInvisible, uninstallInvisible } from './runtime'

export function installBiliLiveInvisible(): void {
  installInvisible(unsafeWindow, undefined, { source: 'be-component' })
}

export function reloadBiliLiveInvisible(): void {
  reloadInvisible(unsafeWindow, undefined, { source: 'be-component' })
}

export function uninstallBiliLiveInvisible(): void {
  uninstallInvisible(unsafeWindow)
}
