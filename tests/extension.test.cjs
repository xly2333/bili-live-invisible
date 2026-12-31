'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const bg = require(path.join(ROOT, 'background.js'));

function createMockChrome(options = {}) {
  const store = Object.assign({}, options.initialStore || {});
  const registered = new Map();
  const calls = {
    register: [],
    unregister: [],
    badgeText: [],
    badgeColor: [],
    title: [],
    set: [],
    get: [],
  };
  const listeners = {
    onInstalled: null,
    onStartup: null,
    onClicked: null,
  };

  const api = {
    storage: {
      local: {
        async get(key) {
          calls.get.push(key);
          if (options.failStorageGet) throw new Error('storage get failed');
          return { [key]: store[key] };
        },
        async set(obj) {
          calls.set.push(obj);
          if (options.failStorageSet) throw new Error('storage set failed');
          Object.assign(store, obj);
        },
      },
    },
    scripting: {
      async registerContentScripts(scripts) {
        calls.register.push(scripts);
        if (options.failRegisterOnce && calls.register.length === 1) {
          throw new Error('Duplicate script ID');
        }
        if (options.failRegisterAlways) throw new Error('register boom');
        for (const s of scripts) {
          if (registered.has(s.id) && !options.allowOverwrite) {
            throw new Error(`Duplicate script ID: ${s.id}`);
          }
          registered.set(s.id, s);
        }
      },
      async unregisterContentScripts(filter) {
        calls.unregister.push(filter);
        if (options.failUnregisterHard) {
          throw new Error('permission revoked');
        }
        if (options.failUnregisterNotFound) {
          throw new Error('Non-existent script ID');
        }
        for (const id of (filter && filter.ids) || []) {
          registered.delete(id);
        }
      },
    },
    action: {
      async setBadgeText(obj) {
        calls.badgeText.push(obj);
        if (options.failUi) throw new Error('ui failed');
      },
      async setBadgeBackgroundColor(obj) {
        calls.badgeColor.push(obj);
        if (options.failUi) throw new Error('ui failed');
      },
      async setTitle(obj) {
        calls.title.push(obj);
        if (options.failUi) throw new Error('ui failed');
      },
      onClicked: {
        addListener(fn) {
          listeners.onClicked = fn;
        },
      },
    },
    runtime: {
      onInstalled: {
        addListener(fn) {
          listeners.onInstalled = fn;
        },
      },
      onStartup: {
        addListener(fn) {
          listeners.onStartup = fn;
        },
      },
    },
  };

  return { api, store, registered, calls, listeners };
}

function readPngDimensions(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length >= 24, `PNG too small: ${filePath}`);
  const sig = '89504e470d0a1a0a';
  assert.equal(buf.subarray(0, 8).toString('hex'), sig, `Invalid PNG signature: ${filePath}`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

async function run() {
  // 1. 首次安装默认启用
  {
    const m = createMockChrome();
    const enabled = await bg.handleInstalled({ reason: 'install' }, m.api);
    assert.equal(enabled, true);
    assert.equal(m.store[bg.STORAGE_KEY], true);
    assert.ok(m.registered.has(bg.SCRIPT_ID));
    const script = m.registered.get(bg.SCRIPT_ID);
    assert.equal(script.world, 'MAIN');
    assert.equal(script.runAt, 'document_start');
    assert.equal(script.persistAcrossSessions, true);
    assert.equal(script.allFrames, true);
    assert.deepEqual(script.js, ['bili-live-invisible.user.js']);
    assert.equal(m.calls.badgeText.at(-1).text, 'ON');
    assert.equal(m.calls.badgeColor.at(-1).color, '#16a34a');
  }

  // 2. 更新重同步（保留已有 OFF 状态）
  {
    const m = createMockChrome({ initialStore: { [bg.STORAGE_KEY]: false } });
    const enabled = await bg.handleInstalled({ reason: 'update' }, m.api);
    assert.equal(enabled, false);
    assert.equal(m.registered.has(bg.SCRIPT_ID), false);
    assert.equal(m.calls.badgeText.at(-1).text, 'OFF');
    assert.equal(m.calls.badgeColor.at(-1).color, '#64748b');
  }

  // 3. 重启恢复
  {
    const m = createMockChrome({ initialStore: { [bg.STORAGE_KEY]: true } });
    const enabled = await bg.handleStartup(m.api);
    assert.equal(enabled, true);
    assert.ok(m.registered.has(bg.SCRIPT_ID));
    assert.equal(m.calls.badgeText.at(-1).text, 'ON');
  }

  // 4. 点击切换 ON -> OFF -> ON
  {
    const m = createMockChrome({ initialStore: { [bg.STORAGE_KEY]: true } });
    assert.equal(await bg.handleActionClicked(m.api), false);
    assert.equal(m.registered.has(bg.SCRIPT_ID), false);
    assert.equal(m.calls.badgeText.at(-1).text, 'OFF');

    assert.equal(await bg.handleActionClicked(m.api), true);
    assert.ok(m.registered.has(bg.SCRIPT_ID));
    assert.equal(m.calls.badgeText.at(-1).text, 'ON');
  }

  // 5. 重复注册/注销幂等
  {
    const m = createMockChrome({ failRegisterOnce: true, failUnregisterNotFound: true });
    await bg.unregisterScriptSafe(m.api);
    const ok = await bg.syncContentScript(m.api, true);
    assert.equal(ok, true);
    assert.ok(m.registered.has(bg.SCRIPT_ID));
    assert.equal(m.calls.register.length, 2);
  }

  // 6. 快速连点串行化
  {
    const m = createMockChrome({ initialStore: { [bg.STORAGE_KEY]: true } });
    const results = await Promise.all([
      bg.handleActionClicked(m.api),
      bg.handleActionClicked(m.api),
      bg.handleActionClicked(m.api),
    ]);
    assert.deepEqual(results, [false, true, false]);
    assert.equal(m.store[bg.STORAGE_KEY], false);
    assert.equal(m.registered.has(bg.SCRIPT_ID), false);
  }

  // 7. storage / 注册失败 / 注销失败 / UI 异常兜底（不得误报状态）
  {
    const m = createMockChrome({
      failStorageGet: true,
      failStorageSet: true,
      failRegisterAlways: true,
      failUi: true,
    });
    assert.equal(await bg.handleInstalled({ reason: 'install' }, m.api), false);
    assert.equal(m.registered.size, 0);
    assert.notEqual(m.store[bg.STORAGE_KEY], true);
    assert.equal(m.calls.badgeText.at(-1).text, 'OFF');

    const m2 = createMockChrome({
      initialStore: { [bg.STORAGE_KEY]: true },
      failUnregisterHard: true,
    });
    m2.registered.set(bg.SCRIPT_ID, { id: bg.SCRIPT_ID });
    assert.equal(await bg.handleActionClicked(m2.api), true);
    assert.equal(m2.store[bg.STORAGE_KEY], true);
    assert.equal(m2.calls.badgeText.at(-1).text, 'ON');
  }

  // 8. 顶层监听器同步注册与真实触发校验
  {
    const m = createMockChrome();
    bg.registerListeners(m.api);
    assert.equal(typeof m.listeners.onInstalled, 'function');
    assert.equal(typeof m.listeners.onStartup, 'function');
    assert.equal(typeof m.listeners.onClicked, 'function');

    m.listeners.onInstalled({ reason: 'install' });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(m.store[bg.STORAGE_KEY], true);
    assert.ok(m.registered.has(bg.SCRIPT_ID));

    m.listeners.onClicked();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(m.store[bg.STORAGE_KEY], false);
    assert.equal(m.registered.has(bg.SCRIPT_ID), false);

    m.listeners.onStartup();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(m.calls.badgeText.at(-1).text, 'OFF');
  }

  // 9. manifest.json 静态结构、单真源与图标尺寸校验
  {
    const manifestPath = path.join(ROOT, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.manifest_version, 3);
    assert.equal(manifest.minimum_chrome_version, '111');
    assert.equal(manifest.content_scripts, undefined);
    assert.deepEqual([...manifest.permissions].sort(), ['scripting', 'storage']);
    assert.deepEqual(manifest.host_permissions, ['https://live.bilibili.com/*']);
    assert.equal(manifest.background.service_worker, 'background.js');
    assert.equal(fs.existsSync(path.join(ROOT, 'bili-live-invisible.user.js')), true);

    for (const size of [16, 48, 128]) {
      const key = String(size);
      assert.equal(manifest.icons[key], `icons/icon-${size}.png`);
      assert.equal(manifest.action.default_icon[key], `icons/icon-${size}.png`);
      const iconPath = path.join(ROOT, 'icons', `icon-${size}.png`);
      assert.equal(fs.existsSync(iconPath), true, `Missing ${iconPath}`);
      const dim = readPngDimensions(iconPath);
      assert.equal(dim.width, size);
      assert.equal(dim.height, size);
    }
  }

  console.log('PASS  全部 9 组扩展测试通过');
}

(async () => {
  try {
    await run();
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  }
})();
