import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { stripTypeScriptTypes } from 'node:module'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SRC_NAMES = ['config', 'rules', 'protocol', 'channels', 'runtime']
const REG_DIR = path.join(
  ROOT,
  'bilibili-evolved-plugin/registry/lib/components/live/bili-live-invisible',
)
const REPO_URL = 'https://github.com/xly2333/bili-live-invisible'
const RAW_URL = 'https://raw.githubusercontent.com/xly2333/bili-live-invisible/main'

const BANNED = [
  ['access', 'key'].join('_'),
  ['is', 'anchor'].join('_'),
  ['273', '022'].join(''),
  ['daxue', 'soutijiang'].join(''),
  ['not', 'mock', 'enter', 'effect'].join('_'),
]

const DOC_TEST_RELS = [
  'tests/sandbox.cjs',
  'tests/rewrite.test.cjs',
  'tests/be.test.cjs',
  'README.md',
  'README_EN.md',
  'CHANGELOG.md',
  'docs/CODE-REVIEW.md',
]

const INTERNAL_ID_MAP = [
  ['parseDanmakuHeader', '_pdh'],
  ['rewritePayloadObject', '_rpo'],
  ['rewriteUrlParams', '_rup'],
  ['rewriteJsonText', '_rjt'],
  ['rewriteFormText', '_rft'],
  ['rewriteHttpBody', '_rhb'],
  ['rewriteWsData', '_rwd'],
  ['rewriteStore', '_rst'],
  ['rewriteFrame', '_rfr'],
  ['rewriteByCt', '_rbc'],
  ['simulateBlockedXhr', '_sbx'],
  ['clearXhrProps', '_cxp'],
  ['dispatchXhr', '_dx'],
  ['buildReqInit', '_bri'],
  ['getHeaderValue', '_ghv'],
  ['matchBlockRule', '_mbr'],
  ['extractHostname', '_eh'],
  ['isValidConfigValue', '_ivc'],
  ['normalizeConfig', '_nc'],
  ['createStats', '_cs'],
  ['isBiliHost', '_ib'],
  ['resolveUrl', '_ru'],
  ['DEFAULT_CONFIG', '_DC'],
  ['STATIC_ASSET_RE', '_SA'],
  ['BILI_HOST_RE', '_BH'],
  ['BLOCKED_HEADERS', '_BHDR'],
  ['BLOCKED_BODY', '_BB'],
  ['BLOCKED_CT', '_BCT'],
  ['XHR_PROPS', '_XP'],
  ['REQ_KEYS', '_RK'],
  ['WS_AUTH_KEYS', '_WK'],
  ['ROOM_KEYS', '_RM'],
  ['MASK_ROOM_RE', '_MR'],
  ['patchFetch', '_pf'],
  ['patchXhr', '_px'],
  ['patchBeacon', '_pb'],
  ['patchWebSocket', '_pw'],
  ['InvisibleWebSocket', '_IWS'],
  ['controllers', '_ctls'],
  ['logBlock', '_lb'],
  ['setProps', '_sps'],
  ['setProp', '_sp'],
  ['reloadInvisible', '_ri'],
  ['uninstallInvisible', '_ui'],
]

const INTERNAL_ID_RE = new RegExp(
  `\\b(?:${INTERNAL_ID_MAP.map(([k]) => k).join('|')})\\b`,
  'g',
)
const INTERNAL_ID_REPLACEMENTS = new Map(INTERNAL_ID_MAP)

const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const write = (p, text) => {
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, text.replace(/\r\n/g, '\n'), 'utf8')
}

function compactSafeLine(line) {
  if (/[`\/]/.test(line)) return line
  const slots = []
  const masked = line.replace(/'[^'\\]*'|"[^"\\]*"/g, match => {
    const token = `__S${slots.length}__`
    slots.push(match)
    return token
  })
  const compacted = masked
    .replace(/\s*(===|!==|<=|>=|=>|&&|\|\||\?\?|\+=|-=|[=,:;?{}()[\]])\s*/g, '$1')
    .replace(
      /\b(return|const|let|var|function|async|await|if|else|for|of|in|new|typeof|delete|throw|case)\b(?=[A-Za-z0-9_$])/g,
      '$1 ',
    )
  return compacted.replace(/__S(\d+)__/g, (_, idx) => slots[Number(idx)])
}

function mergeLinesSafely(lines) {
  const merged = []
  for (const line of lines) {
    if (!merged.length) {
      merged.push(line)
      continue
    }
    const prev = merged[merged.length - 1]
    if (prev.endsWith(',') && /^[)\]}]/.test(line)) {
      merged[merged.length - 1] = prev.slice(0, -1) + line
      continue
    }
    if (/[(\[{,:?=]$|=>$|&&$|\|\|$|\?\?$/.test(prev)) {
      merged[merged.length - 1] = prev + line
      continue
    }
    if (prev.endsWith('}') && /^(?:else\b|catch\b|[)\]}])/.test(line)) {
      merged[merged.length - 1] = prev + line
      continue
    }
    merged.push(line)
  }
  return merged
}

function shortenInternalIds(code) {
  const slots = []
  const masked = code.replace(
    /`(?:\\[\s\S]|[^`\\])*`|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"/g,
    match => {
      const token = `__L${slots.length}__`
      slots.push(match)
      return token
    },
  )
  const shortened = masked.replace(INTERNAL_ID_RE, match => {
    const replacement = INTERNAL_ID_REPLACEMENTS.get(match)
    return replacement ?? match
  })
  return shortened.replace(/__L(\d+)__/g, (_, idx) => slots[Number(idx)])
}

function stripTsToJs(tsCode) {
  const step1 = stripTypeScriptTypes(tsCode, { mode: 'strip' })
    .split('\n')
    .map(l => l.trim().replace(/ {2,}/g, ' ').replace(/ ([,;)])/g, '$1'))
    .filter(l => l && !l.startsWith('//'))
  const step2 = step1.map(compactSafeLine)
  const merged = mergeLinesSafely(step2).join('\n')
  return shortenInternalIds(merged)
}

function bundleTsCore() {
  const parts = SRC_NAMES.map(n => {
    let s = read(`src/${n}.ts`)
    s = s.replace(/^import\s+[\s\S]*?from\s+['"]\.\/[^'"]+['"]\s*;?\s*$/gm, '')
    s = s.replace(
      /^export\s+(?=(?:async\s+)?(?:function|const|let|var|class|interface|type)\b)/gm,
      '',
    )
    return s
  })
  return stripTsToJs(parts.join('\n'))
}

function buildTargets(coreJs) {
  const userJs = `// ==UserScript==
// @name         Bilibili 直播隐身观看
// @namespace    ${REPO_URL}
// @version      3.0.0
// @description  屏蔽直播间统计上报并匿名化弹幕 WebSocket 鉴权载荷
// @match        https://live.bilibili.com/*
// @run-at       document-start
// @grant        none
// @homepageURL  ${REPO_URL}
// @supportURL   ${REPO_URL}/issues
// @downloadURL  ${RAW_URL}/bili-live-invisible.user.js
// @updateURL    ${RAW_URL}/bili-live-invisible.user.js
// ==/UserScript==
(() => {
${coreJs}
installInvisible(window,undefined,{earlyMark:true,source:'userscript'})
})()
`

  const umdJs = `(function(root,factory){
if(typeof exports==='object'&&typeof module==='object')module.exports=factory()
else if(typeof define==='function'&&define.amd)define([],factory)
else if(typeof exports==='object')exports['live/bili-live-invisible-full']=factory()
else root['live/bili-live-invisible-full']=factory()
})(typeof self!=='undefined'?self:globalThis,function(){
${coreJs}
return{name:'live.invisibleView.full',displayName:'直播隐身观看 · 完整版',author:{name:'xly2333',link:'https://github.com/xly2333'},async setup(){const api=installInvisible(resolveHostWindow(typeof unsafeWindow!=='undefined'?unsafeWindow:undefined),undefined,{source:'be-umd'})
return{api,uninstall(){api?.uninstall()}}}}})
`

  const pluginJs = `(() => {
${coreJs}
return{name:'biliLiveInvisible',displayName:'直播隐身观看',author:[{name:'xly2333',link:'https://github.com/xly2333'}],setup:()=>{const api=installInvisible(resolveHostWindow(typeof unsafeWindow!=='undefined'?unsafeWindow:undefined),undefined,{source:'be-plugin'});return{api,uninstall(){api?.uninstall()}}},}})()
`

  const outUser = path.join(ROOT, 'bili-live-invisible.user.js')
  const outUmd = path.join(ROOT, 'bilibili-evolved/live.invisibleView.full.js')
  const outPlugin = path.join(
    ROOT,
    'bilibili-evolved-plugin/installable/bili-live-invisible.be-plugin.js',
  )

  write(outUser, userJs)
  write(outUmd, umdJs)
  write(outPlugin, pluginJs)

  for (const n of SRC_NAMES) {
    write(path.join(REG_DIR, `${n}.ts`), read(`src/${n}.ts`))
  }

  const interceptorTs = [
    "import { installInvisible, reloadInvisible, uninstallInvisible } from './runtime'",
    '',
    'export function installBiliLiveInvisible(): void {',
    "  installInvisible(unsafeWindow, undefined, { source: 'be-component' })",
    '}',
    '',
    'export function reloadBiliLiveInvisible(): void {',
    "  reloadInvisible(unsafeWindow, undefined, { source: 'be-component' })",
    '}',
    '',
    'export function uninstallBiliLiveInvisible(): void {',
    "  uninstallInvisible(unsafeWindow)",
    '}',
    '',
  ].join('\n')
  write(path.join(REG_DIR, 'interceptor.ts'), interceptorTs)

  return [outUser, outUmd, outPlugin]
}

function collectCheckedFiles(jsOutputs) {
  const files = new Set([
    path.join(ROOT, 'scripts/build.mjs'),
    ...SRC_NAMES.map(n => path.join(ROOT, `src/${n}.ts`)),
    ...jsOutputs,
  ])
  if (fs.existsSync(REG_DIR)) {
    for (const entry of fs.readdirSync(REG_DIR)) {
      const full = path.join(REG_DIR, entry)
      if (fs.statSync(full).isFile()) files.add(full)
    }
  }
  return [...files]
}

function checkEncodingAndSize(file, checkBanned) {
  const buf = fs.readFileSync(file)
  const rel = path.relative(ROOT, file)
  const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
  const hasCr = buf.includes(0x0d)
  const hit = checkBanned ? BANNED.find(w => buf.toString('utf8').includes(w)) : undefined
  const over = buf.byteLength >= 20480
  if (hasBom || hasCr || hit || over) {
    console.error(`GATE FAIL ${rel}: bom=${hasBom} cr=${hasCr} over=${over} banned=${hit || '-'}`)
    return { ok: false, line: `${rel}: ${buf.byteLength} B` }
  }
  return { ok: true, line: `${rel}: ${buf.byteLength} B` }
}

function runGates(jsOutputs) {
  const files = collectCheckedFiles(jsOutputs)
  let failed = false
  const summary = []
  for (const file of files) {
    const res = checkEncodingAndSize(file, true)
    if (!res.ok) failed = true
    summary.push(res.line)
  }
  for (const rel of DOC_TEST_RELS) {
    const full = path.join(ROOT, rel)
    if (!fs.existsSync(full)) continue
    const res = checkEncodingAndSize(full, false)
    if (!res.ok) failed = true
    summary.push(res.line)
  }
  for (const file of jsOutputs) {
    const code = fs.readFileSync(file, 'utf8')
    try {
      new vm.Script(code, { filename: path.relative(ROOT, file) })
    } catch (err) {
      failed = true
      console.error(`SYNTAX FAIL ${path.relative(ROOT, file)}: ${err.message}`)
    }
  }
  console.log(summary.join('\n'))
  if (failed) process.exit(1)
}

const jsOutputs = buildTargets(bundleTsCore())
runGates(jsOutputs)
