'use strict'

const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { createSandbox, runInBeLoadFeatureCodeSandbox } = require('./sandbox.cjs')

const ROOT = path.resolve(__dirname, '..')
const REG = 'bilibili-evolved-plugin/registry/lib/components/live/bili-live-invisible'
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const files = {
  user: 'bili-live-invisible.user.js',
  umd: 'bilibili-evolved/live.invisibleView.full.js',
  panel: 'bilibili-evolved-plugin/installable/bili-live-invisible.be-plugin.js',
}
const blocked = 'https://data.bilibili.com/log'
const room = 'https://api.live.bilibili.com/room?room_id=12'
const tick = () => new Promise(resolve => setTimeout(resolve, 5))
const rewrite = api => api.reload({ rewriteRoomId: true, maskRoomId: '34' })

function refs(page) {
  const xhr = page.XMLHttpRequest.prototype
  return [page.fetch, xhr.open, xhr.send, xhr.abort, page.navigator.sendBeacon,
    page.WebSocket, page.WebSocket.prototype.send]
}
const diff = (page, original) => refs(page).filter((fn, i) => fn !== original[i]).length
function user(sb) {
  const page = sb.sandbox
  sb.runScript(read(files.user), files.user, { window: page, self: page })
  return page.__BILI_INVISIBLE__
}

function plugin(sb, kind) {
  return runInBeLoadFeatureCodeSandbox(read(files[kind]), { sb }).plugin
}

function component(sb, external = {}) {
  const ts = require('typescript')
  const cache = {
    '@/components/define': { defineComponentMetadata: value => value },
    '@/core/utils/urls': { liveUrls: [/^https:\/\/live\.bilibili\.com\/(blanc\/)?\d+/] },
    ...external,
  }
  sb.globals.componentsTags = { live: 'live' }
  function load(id) {
    if (Object.hasOwn(cache, id)) return cache[id]
    const rel = path.posix.join(REG, id + '.ts')
    const code = ts.transpileModule(read(rel), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    const out = cache[id] = {}
    vm.compileFunction(code, ['require', 'exports'], {
      filename: rel, parsingContext: sb.globals,
    })(load, out)
    return out
  }
  return load('./index').component
}

async function install(sb, kind) {
  if (kind === 'user') {
    const api = user(sb)
    return { api, uninstall: api.uninstall }
  }
  if (kind === 'component') {
    const mod = component(sb)
    mod.entry()
    return { api: sb.sandbox.__BILI_INVISIBLE__, uninstall: mod.unload }
  }
  return plugin(sb, kind).setup()
}

module.exports = { createSandbox, blocked, room, tick, rewrite, refs, diff,
  user, install, plugin, component, files, read, ROOT, REG }
