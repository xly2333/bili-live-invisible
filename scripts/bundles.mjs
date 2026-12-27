import { compact, javascript } from './compact.mjs'

const REPO_URL = 'https://github.com/xly2333/bili-live-invisible'
const RAW_URL = 'https://raw.githubusercontent.com/xly2333/bili-live-invisible/main'

export function bundles(read, minify = false) {
  const transform = minify ? compact : javascript
  function bundle(entry) {
    const modules = ['config', 'rules', 'protocol', 'channels', 'fetch', 'xhr', 'runtime']
    const sources = modules.map(name => read('src/' + name + '.ts'))
    return '(()=>{"use strict";' + transform([...sources, entry].join('\n'), true) + '})()\n'
  }

  function factory(umd) {
    const name = umd ? 'live.invisibleView.full' : 'biliLiveInvisible'
    const title = '直播隐身观看' + (umd ? ' · 完整版' : '')
    const author = "{name:'xly2333',link:'https://github.com/xly2333'}"
    const code = bundle(`
      result = {
        name: '${name}', version: VERSION, displayName: '${title}', author: ${umd ? author : '[' + author + ']'},
        ${umd ? 'async ' : ''}setup() {
          const page = typeof unsafeWindow === 'undefined' ? window : unsafeWindow
          return installInvisible(page, '${umd ? 'be-umd' : 'be-plugin'}')
        }
      }
    `)
    return `function(){let result;${code}return result}`
  }

  const version = /export const VERSION = '([^']+)'/.exec(read('src/config.ts'))[1]
  if (version !== JSON.parse(read('package.json')).version) throw Error('Version mismatch')
  const user = `// ==UserScript==
// @name         Bilibili 直播隐身观看
// @namespace    ${REPO_URL}
// @version      ${version}
// @description  屏蔽直播间统计上报并匿名化弹幕 WebSocket 鉴权载荷
// @match        https://live.bilibili.com/*
// @run-at       document-start
// @grant        none
// @homepageURL  ${REPO_URL}
// @supportURL   ${REPO_URL}/issues
// @downloadURL  ${RAW_URL}/bili-live-invisible.user.js
// @updateURL    ${RAW_URL}/bili-live-invisible.user.js
// ==/UserScript==
${bundle("installInvisible(window, 'userscript')")}`
  const umd = `(function(root,factory){
const key='live/bili-live-invisible-full'
if(typeof exports==='object'&&exports){
const plugin=factory()
exports[key]=plugin
if(typeof module==='object'&&module&&module.exports===exports)module.exports=plugin
}else if(typeof module==='object'&&module)module.exports=factory()
else if(typeof define==='function'&&define.amd)define([],factory)
else root[key]=factory()
})(typeof self!=='undefined'?self:globalThis,${factory(true)})
`
  return new Map([
    ['bili-live-invisible.user.js', user],
    ['bilibili-evolved/live.invisibleView.full.js', umd],
    ['bilibili-evolved-plugin/installable/bili-live-invisible.be-plugin.js', '(' + factory(false) + ')()\n'],
  ])
}
