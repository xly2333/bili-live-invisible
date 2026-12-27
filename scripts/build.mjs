import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROOT, REG, preflight, verify } from './gates.mjs'
import { bundles } from './bundles.mjs'
import { compact } from './compact.mjs'

const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8')
export function compile(contents) {
  return '(()=>{' + compact(contents) + '})()\n'
}

export function buildTargets() {
  const { version } = JSON.parse(read('package.json'))
  const lock = JSON.parse(read('package-lock.json'))
  if (lock.version !== version || lock.packages[''].version !== version) {
    throw Error('Lockfile version mismatch, expected ' + version)
  }
  const outputs = bundles(read, true)
  for (const file of fs.readdirSync(path.join(ROOT, 'src'))) {
    if (file.endsWith('.ts')) outputs.set(REG + '/' + file, read('src/' + file))
  }
  outputs.set(REG + '/interceptor.ts', `import { inLiveRoom, installInvisible } from './runtime'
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
`)
  outputs.set(REG + '/index.ts', `import { defineComponentMetadata } from '@/components/define'
import { liveUrls } from '@/core/utils/urls'
import {
  installBiliLiveInvisible,
  reloadBiliLiveInvisible,
  uninstallBiliLiveInvisible,
} from './interceptor'

export const component = defineComponentMetadata({
  name: 'biliLiveInvisible',
  displayName: '直播隐身观看',
  tags: [componentsTags.live],
  urlInclude: liveUrls,
  author: [{ name: 'xly2333', link: 'https://github.com/xly2333' }],
  entry: installBiliLiveInvisible,
  reload: reloadBiliLiveInvisible,
  unload: uninstallBiliLiveInvisible,
})
`)
  return outputs
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  preflight()
  verify(buildTargets(), !process.argv.includes('--check'))
}
