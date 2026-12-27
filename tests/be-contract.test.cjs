'use strict'

// Optional in-memory BE 2.12.0 module factories. No browser storage is read by this suite.
const assert = require('node:assert/strict')
const { createSandbox, component, read, refs, diff, files, tick, blocked, user } = require('./fixtures.cjs')
const { withServer } = require('./network.test.cjs')

function environment(modules, settings, href, options = {}) {
  const noop = () => {}
  const once = fn => {
    let result, called = false
    return (...args) => {
      if (!called) { called = true; result = fn(...args) }
      return result
    }
  }
  const globals = {
    lodash: {
      once, startCase: str => str[0].toUpperCase() + str.slice(1),
      negate: fn => value => !fn(value),
    },
    define: Object.assign(() => { throw Error('AMD branch selected') }, { amd: true }),
    module: { exports: {} },
  }
  const sb = createSandbox({ href, readyState: options.state, globals, fetch: options.fetch })
  const page = sb.sandbox, original = refs(page)
  const matchUrlPattern = value => value.test(href)
  const listeners = new Map()
  const dependencies = {
    2883: {
      settings, getGeneralSettings: () => ({ scriptLoadingMode: options.mode }),
      getComponentSettings: () => ({}),
      isComponentEnabled: c => c.urlInclude.some(matchUrlPattern),
      addComponentListener: (name, fn) => listeners.set(name, fn),
    },
    7300: {
      matchUrlPattern, isIframe: () => false,
      deleteValue: (list, fn) => { const i = list.findIndex(fn); if (i >= 0) list.splice(i, 1) },
    },
    6761: { keys: () => [] }, 8164: { getBuiltInComponents: () => [] },
    2600: { getHook: () => ({ before: noop, after: noop }), addHook: noop },
    798: { monkey: async ({ url }) => {
      assert.equal(url, 'https://example.org/feature.js')
      return options.code
    } },
    4488: { pluginLoadTrace: noop }, 9940: { componentLoadTrace: noop },
    8676: { coreApis: {} }, 895: { registerData: noop, addData: noop, registerAndGetData: noop },
    1149: {}, 1634: {}, 5253: {}, 3828: {}, 2692: {}, 514: {},
  }

  function load(id) {
    if (Object.hasOwn(dependencies, id)) return dependencies[id]
    assert.equal(typeof modules[id], 'string', 'missing BE module ' + id)
    const out = dependencies[id] = {}
    const factory = sb.runScript('(' + modules[id] + ')', 'be-' + id + '.js')
    factory({ exports: out }, out, load)
    return out
  }
  load.r = noop
  load.d = (out, defs) => {
    for (const [key, get] of Object.entries(defs)) {
      Object.defineProperty(out, key, { enumerable: true, get })
    }
  }
  return { sb, page, original, load, listeners }
}

const fresh = () => ({ userPlugins: {}, userComponents: {} })
const refresh = settings => JSON.parse(JSON.stringify(settings))
const live = 'https://live.bilibili.com/42'
const blanc = 'https://live.bilibili.com/blanc/42'
const video = 'https://www.bilibili.com/video/1'

async function run(test, modules) {
  await test('real BE refresh, combined plugins and standalone on a disconnecting server', async () => {
    const settings = fresh()
    const initial = environment(modules, settings, live)
    for (const kind of ['umd', 'panel']) {
      await initial.load(2238).installFeatureFromCode(read(files[kind]))
    }
    const hits = []
    await withServer(req => {
      req.resume()
      req.on('end', () => {
        hits.push(req.method)
        req.socket.destroy()
      })
    }, async origin => {
      const { sb, page, load } = environment(modules, refresh(settings), live, {
        state: 'complete',
        fetch: (url, init) => {
          assert.equal(new URL(url).origin, origin)
          return fetch(url, init)
        },
      })
      const api = user(sb)
      const installed = refs(page)
      load(2883).getGeneralSettings = () => ({ scriptLoadingMode: load(7104).LoadingMode.Delay })
      await load(6826).loadAllComponents()
      assert.equal(load(8920).plugins.length, 2)
      assert.equal(diff(page, installed), 0)
      assert.equal(page.__BILI_INVISIBLE__, api)
      for (const enabled of [true, false]) {
        api.set('enabled', enabled)
        await assert.rejects(page.fetch(origin + '/', { method: 'POST', body: 'sample' }), TypeError)
        assert.deepEqual(hits.splice(0), ['POST'])
      }
      // BE uses allSettled. Prove that plugin setup actually acquired the shared hooks.
      api.uninstall()
      assert.equal(page.__BILI_INVISIBLE__, api)
      assert.equal(diff(page, installed), 0)
      api.set('enabled', true)
      assert.deepEqual(await (await page.fetch(blocked)).json(), { code: 0 })
    })
  })

  for (const kind of ['umd', 'panel']) {
    for (const way of ['file', 'url']) {
      await test('real BE 2.12.0 / ' + kind + ' / ' + way, async () => {
        const settings = fresh()
        const code = read(files[kind])
        const initial = environment(modules, settings, live, { code })
        const installer = initial.load(2238)
        const result = way === 'file' ? await installer.installFeatureFromCode(code) :
          await installer.installFeature('https://example.org/feature.js')
        const name = result.metadata.name
        assert.equal(settings.userPlugins[name].code, code)
        assert.equal(diff(initial.page, initial.original), 0)
        for (const [href, mode, state, event] of [
          [live, 'Delay', 'loading', 'load'], [blanc, 'Race', 'loading', 'DOMContentLoaded'],
          [live, 'Race', 'interactive'], [blanc, 'Delay', 'complete'],
          [video, 'Delay', 'complete'], ['https://live.bilibili.com/', 'Race', 'interactive'],
        ]) {
          const persisted = refresh(settings)
          const env = environment(modules, persisted, href, { state })
          const { page, original, sb, load } = env
          const loadingMode = load(7104).LoadingMode[mode]
          load(2883).getGeneralSettings = () => ({ scriptLoadingMode: loadingMode })
          const loading = load(6826).loadAllComponents()
          if (event) {
            await tick()
            assert.equal(diff(page, original), 0)
            if (event === 'load') page.dispatchEvent(new Event(event))
            else page.document.dispatchEvent(new Event(event))
          }
          let timer
          try {
            await Promise.race([loading, new Promise((_, reject) => {
              timer = setTimeout(() => reject(Error('BE lifecycle timeout')), 1000)
            })])
          } finally { clearTimeout(timer) }
          const expected = load(320).matchCurrentPage(load(320).liveUrls)
          assert.equal(load(8920).plugins.length, 1)
          assert.equal(sb.errors.length, 0)
          assert.equal(diff(page, original), expected ? 7 : 0)
          assert.equal(!!page.__BILI_INVISIBLE__, expected)
          assert.equal(sb.globals.__BILI_INVISIBLE__, undefined)
          await page.fetch(blocked)
          assert.equal(sb.seen.length, expected ? 0 : 1)
          await load(8920).uninstallPlugin(name)
          assert.equal(Object.hasOwn(persisted.userPlugins, name), false)
          assert.equal(diff(page, original), expected ? 7 : 0)
          const after = environment(modules, refresh(persisted), href, { state: 'complete', mode: loadingMode })
          await after.load(6826).loadAllComponents()
          assert.equal(diff(after.page, after.original), 0)
        }
      })
    }
  }
  await test('real BE component entry, unload, reload and liveUrls', async () => {
    for (const href of [live, blanc, live + '?test=1', blanc + '/extra', live + 'abc',
      'https://live.bilibili.com/blanc/', 'https://live.bilibili.com/list/42',
      'http://live.bilibili.com/42', 'https://live.bilibili.com.example.org/42', video]) {
      const { sb, load } = environment(modules, fresh(), href)
      const urls = load(320)
      assert.equal(Boolean(user(sb)), urls.matchCurrentPage(urls.liveUrls), href)
    }
    for (const href of [live, blanc, video, 'https://live.bilibili.com/']) {
      const { sb, page, load, original, listeners } = environment(modules, fresh(), href)
      const c = component(sb, {
        '@/components/define': load(5678), '@/core/utils/urls': load(320),
      })
      await load(6826).loadComponent(c)
      const count = href === live || href === blanc ? 7 : 0
      assert.equal(diff(page, original), count)
      await listeners.get(c.name)(false)
      assert.equal(diff(page, original), 0)
      await listeners.get(c.name)(true)
      assert.equal(diff(page, original), count)
    }
  })
}

module.exports = { run }
