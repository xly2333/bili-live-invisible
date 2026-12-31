'use strict';

const STORAGE_KEY = 'invisibleEnabled';
const SCRIPT_ID = 'bili-live-invisible-main';
const MATCHES = ['https://live.bilibili.com/*'];
const SCRIPT_FILES = ['bili-live-invisible.user.js'];

const BADGE_ON = { text: 'ON', color: '#16a34a' };
const BADGE_OFF = { text: 'OFF', color: '#64748b' };

let queueTail = Promise.resolve();

function enqueue(task) {
  const prev = queueTail;
  const run = (async () => {
    try {
      await prev;
    } catch (_) {}
    return await task();
  })();
  queueTail = (async () => {
    try {
      await run;
    } catch (_) {}
  })();
  return run;
}

function getChromeApi(overrideApi) {
  if (overrideApi) return overrideApi;
  return typeof chrome !== 'undefined' ? chrome : null;
}

function isNotFoundError(err) {
  const msg = String((err && err.message) || err || '').toLowerCase();
  return msg.includes('not found') || msg.includes('non-existent') || msg.includes('does not exist');
}

function isDuplicateError(err) {
  const msg = String((err && err.message) || err || '').toLowerCase();
  return msg.includes('duplicate') || msg.includes('already exists');
}

async function readEnabledState(api) {
  try {
    if (!api || !api.storage || !api.storage.local || typeof api.storage.local.get !== 'function') {
      return true;
    }
    const data = await api.storage.local.get(STORAGE_KEY);
    if (!data || typeof data[STORAGE_KEY] !== 'boolean') return true;
    return data[STORAGE_KEY];
  } catch (_) {
    return true;
  }
}

async function writeEnabledState(api, enabled) {
  try {
    if (!api || !api.storage || !api.storage.local || typeof api.storage.local.set !== 'function') {
      return;
    }
    await api.storage.local.set({ [STORAGE_KEY]: Boolean(enabled) });
  } catch (_) {}
}

async function updateActionUi(api, enabled) {
  const action = api && api.action;
  if (!action) return;
  const badge = enabled ? BADGE_ON : BADGE_OFF;
  const title = enabled
    ? 'B站隐身：开启（点击切换，刷新直播间生效）'
    : 'B站隐身：关闭（点击切换，刷新直播间生效）';

  try {
    if (typeof action.setBadgeText === 'function') {
      await action.setBadgeText({ text: badge.text });
    }
  } catch (_) {}

  try {
    if (typeof action.setBadgeBackgroundColor === 'function') {
      await action.setBadgeBackgroundColor({ color: badge.color });
    }
  } catch (_) {}

  try {
    if (typeof action.setTitle === 'function') {
      await action.setTitle({ title });
    }
  } catch (_) {}
}

async function unregisterScriptSafe(api) {
  const scripting = api && api.scripting;
  if (!scripting || typeof scripting.unregisterContentScripts !== 'function') return false;
  try {
    await scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
    return true;
  } catch (err) {
    return isNotFoundError(err);
  }
}

async function syncContentScript(api, enabled) {
  const scripting = api && api.scripting;
  if (!scripting) return false;

  const removed = await unregisterScriptSafe(api);
  if (!enabled) return removed;

  if (typeof scripting.registerContentScripts !== 'function') return false;
  const scriptConfig = {
    id: SCRIPT_ID,
    matches: MATCHES,
    js: SCRIPT_FILES,
    world: 'MAIN',
    runAt: 'document_start',
    allFrames: true,
    persistAcrossSessions: true,
  };

  try {
    await scripting.registerContentScripts([scriptConfig]);
    return true;
  } catch (err) {
    if (isDuplicateError(err)) {
      await unregisterScriptSafe(api);
      try {
        await scripting.registerContentScripts([scriptConfig]);
        return true;
      } catch (_) {}
    }
    return false;
  }
}

async function applyState(enabled, overrideApi) {
  const api = getChromeApi(overrideApi);
  const normalized = Boolean(enabled);
  const synced = await syncContentScript(api, normalized);
  const effective = normalized ? synced : !synced;
  await updateActionUi(api, effective);
  return effective;
}

async function handleInstalled(details, overrideApi) {
  return enqueue(async () => {
    const api = getChromeApi(overrideApi);
    const reason = details && details.reason;
    let enabled = await readEnabledState(api);

    if (reason === 'install') {
      enabled = true;
    }

    const effective = await applyState(enabled, api);
    if (reason === 'install' || reason === 'update') {
      await writeEnabledState(api, effective);
    }
    return effective;
  });
}

async function handleStartup(overrideApi) {
  return enqueue(async () => {
    const api = getChromeApi(overrideApi);
    const enabled = await readEnabledState(api);
    return applyState(enabled, api);
  });
}

async function handleActionClicked(overrideApi) {
  return enqueue(async () => {
    const api = getChromeApi(overrideApi);
    const current = await readEnabledState(api);
    const next = !current;
    const effective = await applyState(next, api);
    await writeEnabledState(api, effective);
    return effective;
  });
}

function registerListeners(overrideApi) {
  const api = getChromeApi(overrideApi);
  if (!api) return;

  if (api.runtime && api.runtime.onInstalled && typeof api.runtime.onInstalled.addListener === 'function') {
    api.runtime.onInstalled.addListener((details) => {
      void handleInstalled(details, api);
    });
  }

  if (api.runtime && api.runtime.onStartup && typeof api.runtime.onStartup.addListener === 'function') {
    api.runtime.onStartup.addListener(() => {
      void handleStartup(api);
    });
  }

  if (api.action && api.action.onClicked && typeof api.action.onClicked.addListener === 'function') {
    api.action.onClicked.addListener(() => {
      void handleActionClicked(api);
    });
  }
}

const isCommonJs = typeof module !== 'undefined' && module && module.exports;
if (isCommonJs) {
  module.exports = {
    STORAGE_KEY,
    SCRIPT_ID,
    MATCHES,
    SCRIPT_FILES,
    readEnabledState,
    writeEnabledState,
    updateActionUi,
    unregisterScriptSafe,
    syncContentScript,
    applyState,
    handleInstalled,
    handleStartup,
    handleActionClicked,
    registerListeners,
  };
} else {
  registerListeners();
}
