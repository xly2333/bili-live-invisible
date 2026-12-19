// ==UserScript==
// @name         Bilibili Live 隐身观看（含身份字段改写）
// @namespace    local.bili.live.invisible
// @version      2.3.0
// @description  屏蔽上报请求 + 按参考模块语义改写 access_key / room_id / uid
// @author       xly2333
// @license      MIT
// @match        https://live.bilibili.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

/*
 * 三处身份字段改写，语义逐条对齐参考 APK（io.github.lzghzr.biliveinvisible v1.1.0）：
 *   [R1] 集合含 is_anchor | hb | heart_beat   → remove("access_key")
 *   [R2] 集合含 not_mock_enter_effect         → replace("room_id", "273022")  仅当键存在
 *   [R3] 集合含 uid 且含 group                → uid := 0
 *
 * ── v2.3.0 全量审计加固 ──
 *  1. 协议相对与相对路径（//data.bilibili.com/...、/xlive/.../tracker/...）先做基准 URL 归一化再匹配拦截规则，堵住 // 协议相对上报漏网。
 *  2. 修复 fetch(req, init) 同时传入 Request 与 init.body 时忽略 init.body 改写的边界漏洞。
 *  3. Request 异步分支新增 application/x-www-form-urlencoded 表单改写支持，非文本/二进制流仍零触碰放行。
 *  4. 被拦 XHR 完整兼容 responseType（json/arraybuffer/blob/text）并补齐 getResponseHeader / getAllResponseHeaders / responseURL。
 */

(function () {
  'use strict';

  const CONFIG = {
    blockAnalytics: true,
    blockPresenceReport: true,
    blockLowRisk: true,
    rewriteAccessKey: true,   // R1
    rewriteRoomId: true,      // R2
    rewriteUid: true,         // R3
    rewriteWebSocket: true,
    domainWhitelist: true,
    debug: false,
  };

  const TARGET_ROOM_ID = '273022';
  const R1_TRIGGERS = ['is_anchor', 'hb', 'heart_beat'];
  const R2_TRIGGER = 'not_mock_enter_effect';
  const R3_KEY = 'uid';
  const R3_GATE = 'group';

  const BILI_HOST_RE = /(^|\.)bilibili\.com$|(^|\.)bilivideo\.com$/i;
  const REWRITE_KEY_RE = /"(?:access_key|room_id|uid|group|is_anchor|hb|heart_beat|not_mock_enter_effect)"/;
  const FORM_KEY_RE = /(?:^|[?&])(?:access_key|room_id|uid|group|is_anchor|hb|heart_beat|not_mock_enter_effect)=/;

  const log = (...a) => { if (CONFIG.debug) console.info('[bili-rewrite]', ...a); };

  function resolveUrl(rawUrl) {
    const s = String(rawUrl || '');
    if (!s) return '';
    try {
      return new URL(s, location.href).href;
    } catch (_) {
      return s;
    }
  }

  function isRewriteTarget(rawUrl) {
    if (!CONFIG.domainWhitelist) return true;
    try {
      return BILI_HOST_RE.test(new URL(String(rawUrl), location.href).hostname);
    } catch (_) {
      return false;
    }
  }

  function applyRewrites({ has, del, set, tag }) {
    const hits = [];

    if (CONFIG.rewriteAccessKey) {
      const trigger = R1_TRIGGERS.find((k) => has(k));
      if (trigger && has('access_key')) {
        del('access_key');
        hits.push(`R1(${trigger})`);
      }
    }

    if (CONFIG.rewriteRoomId) {
      if (has(R2_TRIGGER) && has('room_id')) {
        set('room_id', TARGET_ROOM_ID);
        hits.push('R2');
      }
    }

    if (CONFIG.rewriteUid) {
      if (has(R3_KEY) && has(R3_GATE)) {
        set(R3_KEY, 0);
        hits.push('R3');
      }
    }

    if (hits.length) log(tag, hits.join('+'));
    return hits;
  }

  function rewriteUrl(rawUrl) {
    if (!CONFIG.rewriteAccessKey && !CONFIG.rewriteRoomId && !CONFIG.rewriteUid) return rawUrl;
    let u;
    try { u = new URL(rawUrl, location.href); } catch (_) { return rawUrl; }
    if (CONFIG.domainWhitelist && !BILI_HOST_RE.test(u.hostname)) return rawUrl;
    if (!u.search || !FORM_KEY_RE.test(u.search)) return rawUrl;
    const sp = u.searchParams;

    const hits = applyRewrites({
      has: (k) => sp.has(k),
      del: (k) => sp.delete(k),
      set: (k, v) => sp.set(k, String(v)),
      tag: 'url ' + u.pathname,
    });
    return hits.length ? u.toString() : rawUrl;
  }

  function rewriteJsonText(text) {
    if (typeof text !== 'string' || !REWRITE_KEY_RE.test(text)) return null;
    let obj;
    try { obj = JSON.parse(text); } catch (_) { return null; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

    const hits = applyRewrites({
      has: (k) => Object.prototype.hasOwnProperty.call(obj, k),
      del: (k) => { delete obj[k]; },
      set: (k, v) => { obj[k] = v; },
      tag: 'json',
    });
    return hits.length ? JSON.stringify(obj) : null;
  }

  function rewriteFormText(text) {
    if (typeof text !== 'string' || !/^[^=&\s]+=/.test(text) || !FORM_KEY_RE.test('?' + text)) return null;
    let sp;
    try { sp = new URLSearchParams(text); } catch (_) { return null; }

    const hits = applyRewrites({
      has: (k) => sp.has(k),
      del: (k) => sp.delete(k),
      set: (k, v) => sp.set(k, String(v)),
      tag: 'form',
    });
    return hits.length ? sp.toString() : null;
  }

  function rewriteBody(body, url) {
    if (body == null || (url !== undefined && !isRewriteTarget(url))) return null;
    if (typeof body === 'string') {
      return rewriteJsonText(body) || rewriteFormText(body);
    }
    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
      const hits = applyRewrites({
        has: (k) => body.has(k),
        del: (k) => body.delete(k),
        set: (k, v) => body.set(k, String(v)),
        tag: 'urlsearchparams',
      });
      return hits.length ? body : null;
    }
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      const hits = applyRewrites({
        has: (k) => body.has(k),
        del: (k) => body.delete(k),
        set: (k, v) => body.set(k, String(v)),
        tag: 'formdata',
      });
      return hits.length ? body : null;
    }
    return null;
  }

  const STATIC_ASSET = /\.(js|css|png|jpe?g|gif|webp|svg|ico|ttf|woff2?|eot|svga|mp4|m4s|m3u8|wasm|map)(\?|#|$)/i;

  const RULES = [
    { name: 'bili-data-log', tier: 'analytics',
      test: (u) => /^https?:\/\/data\.bilibili\.com\//.test(u) },
    { name: 'bilivideo-data-log', tier: 'analytics',
      test: (u) => /^https?:\/\/data\.bilivideo\.com\//.test(u) },
    { name: 'live-trace', tier: 'analytics',
      test: (u) => /^https?:\/\/live-trace\.bilibili\.com\//.test(u) },
    { name: 'tracker-conf', tier: 'low',
      test: (u) => /^https?:\/\/api\.live\.bilibili\.com\/xlive\/open-interface\/v2\/tracker\//.test(u)
        || /^https?:\/\/live\.bilibili\.com\/xlive\/open-interface\/v2\/tracker\//.test(u) },
    { name: 'rum-collect', tier: 'analytics',
      test: (u) => /^https?:\/\/rumt-zh\.com\/collect\//.test(u) },
    { name: 'third-party-log', tier: 'analytics',
      test: (u) => /^https?:\/\/nlog\.daxuesoutijiang\.com\//.test(u) },
    { name: 'hdslb-log', tier: 'low',
      test: (u) => /^https?:\/\/[^/]*hdslb\.com\/.*\/log\//i.test(u) && !STATIC_ASSET.test(u) },
    { name: 'x-report', tier: 'low',
      test: (u) => /^https?:\/\/api\.live\.bilibili\.com\/.*\/report/i.test(u) },
    { name: 'msg-report', tier: 'low',
      test: (u) => /MsgReport/i.test(u) },
    { name: 'heartbeat-http', tier: 'low',
      test: (u) => /\/heart[_/]?beat/i.test(u) },
  ];

  const ruleEnabled = (r) =>
    r.tier === 'analytics' ? CONFIG.blockAnalytics
      : r.tier === 'low' ? CONFIG.blockLowRisk && CONFIG.blockPresenceReport
        : false;

  const blockedRule = (url) => {
    const u = resolveUrl(url);
    if (!u) return undefined;
    const r = RULES.find((x) => ruleEnabled(x) && x.test(u));
    if (r) log('blocked', r.name, u);
    return r;
  };

  const EMPTY_OK = () => new Response('{"code":0}', {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });

  function getHeaderValue(headers, name) {
    if (!headers) return '';
    const low = name.toLowerCase();
    if (typeof headers.get === 'function') return String(headers.get(name) || '');
    if (Array.isArray(headers)) {
      const hit = headers.find((p) => Array.isArray(p) && String(p[0]).toLowerCase() === low);
      return hit ? String(hit[1] || '') : '';
    }
    if (typeof headers === 'object') {
      const k = Object.keys(headers).find((x) => x.toLowerCase() === low);
      return k ? String(headers[k] || '') : '';
    }
    return '';
  }

  // ── fetch ──
  const rawFetch = window.fetch;
  if (rawFetch) {
    window.fetch = function (input, init) {
      try {
        let url = '';
        let body = null;
        let isRequest = false;
        const hasInitBody = !!(init && init.body !== undefined);

        if (typeof input === 'string') {
          url = input;
          body = init && init.body;
        } else if (typeof URL !== 'undefined' && input instanceof URL) {
          url = input.href;
          body = init && init.body;
        } else if (input && typeof input === 'object') {
          url = input.url || '';
          isRequest = typeof Request !== 'undefined' && input instanceof Request;
          body = init && init.body;
        }

        if (blockedRule(url)) return Promise.resolve(EMPTY_OK());
        if (!isRewriteTarget(url)) return rawFetch.apply(this, arguments);

        const newUrl = rewriteUrl(url);
        const newBody = rewriteBody(body, url);
        const urlChanged = newUrl !== url;
        const bodyChanged = newBody !== null;

        if (!urlChanged && !bodyChanged && !isRequest) return rawFetch.apply(this, arguments);

        // Request 实例且 init 未覆盖 body：异步安全检查 Request 自带 body
        if (isRequest && !hasInitBody) {
          return (async () => {
            try {
              const method = String((init && init.method) || input.method || 'GET').toUpperCase();
              if (method === 'GET' || method === 'HEAD') {
                if (!urlChanged) return rawFetch.call(this, input, init);
                const req = new Request(newUrl, {
                  method: input.method,
                  headers: input.headers,
                  mode: input.mode,
                  credentials: input.credentials,
                  cache: input.cache,
                  redirect: input.redirect,
                  referrer: input.referrer,
                  integrity: input.integrity,
                });
                return rawFetch.call(this, req, init);
              }

              let bodyText = null;
              let readFailed = false;
              try { bodyText = await input.clone().text(); }
              catch (_) { readFailed = true; }
              if (readFailed) return rawFetch.call(this, input, init);

              const ct = getHeaderValue((init && init.headers) || input.headers, 'content-type').toLowerCase();
              const isJsonText = !!bodyText && /^\s*[[{]/.test(bodyText);
              const isFormText = !!bodyText && (ct.includes('application/x-www-form-urlencoded') || (!ct && /^[^=&\s]+=/.test(bodyText) && FORM_KEY_RE.test('?' + bodyText)));
              const rewritten = isJsonText ? rewriteJsonText(bodyText) : isFormText ? rewriteFormText(bodyText) : null;

              if (!urlChanged && rewritten === null) return rawFetch.call(this, input, init);
              if (!isJsonText && !isFormText) return rawFetch.call(this, input, init);

              const req = new Request(newUrl, {
                method: input.method,
                headers: input.headers,
                body: rewritten !== null ? rewritten : bodyText,
                mode: input.mode,
                credentials: input.credentials,
                cache: input.cache,
                redirect: input.redirect,
                referrer: input.referrer,
                integrity: input.integrity,
              });
              return rawFetch.call(this, req, init);
            } catch (e) {
              log('request rebuild fallback', e && e.message);
              return rawFetch.call(this, input, init);
            }
          })();
        }

        // Request 实例但 init 显式传入了 body：合并 Request 属性与改写后的 init.body
        if (isRequest && hasInitBody) {
          if (!urlChanged && !bodyChanged) return rawFetch.apply(this, arguments);
          const mergedInit = Object.assign({
            method: input.method,
            headers: input.headers,
            mode: input.mode,
            credentials: input.credentials,
            cache: input.cache,
            redirect: input.redirect,
            referrer: input.referrer,
            integrity: input.integrity,
          }, init || {});
          if (bodyChanged) mergedInit.body = newBody;
          return rawFetch.call(this, newUrl, mergedInit);
        }

        const nextInit = Object.assign({}, init || {});
        if (bodyChanged) nextInit.body = newBody;
        return rawFetch.call(this, newUrl, nextInit);
      } catch (e) {
        log('fetch fallback', e && e.message);
        return rawFetch.apply(this, arguments);
      }
    };
  }

  // ── XMLHttpRequest ──
  const XHR = window.XMLHttpRequest;
  if (XHR) {
    const rawOpen = XHR.prototype.open;
    const rawSend = XHR.prototype.send;

    XHR.prototype.open = function (method, url) {
      try {
        this.__biliRawUrl = String(url);
        this.__biliUrl = rewriteUrl(this.__biliRawUrl);
        const args = Array.prototype.slice.call(arguments);
        args[1] = this.__biliUrl;
        return rawOpen.apply(this, args);
      } catch (e) {
        log('xhr.open fallback', e && e.message);
        return rawOpen.apply(this, arguments);
      }
    };

    XHR.prototype.send = function (body) {
      try {
        const rawUrl = this.__biliRawUrl || this.__biliUrl || '';
        if (blockedRule(rawUrl)) {
          const xhr = this;
          const resolvedUrl = resolveUrl(rawUrl);
          setTimeout(() => {
            const text = '{"code":0}';
            const rt = xhr.responseType || '';
            let responseVal = text;
            if (rt === 'json') {
              responseVal = { code: 0 };
            } else if (rt === 'arraybuffer') {
              responseVal = new ArrayBuffer(0);
            } else if (rt === 'blob' && typeof Blob !== 'undefined') {
              responseVal = new Blob([text], { type: 'application/json' });
            }
            const props = {
              readyState: { value: 4, configurable: true },
              status: { value: 200, configurable: true },
              statusText: { value: 'OK', configurable: true },
              responseURL: { value: resolvedUrl, configurable: true },
              response: { value: responseVal, configurable: true },
              getResponseHeader: {
                value: (name) => (String(name || '').toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null),
                configurable: true,
              },
              getAllResponseHeaders: {
                value: () => 'content-type: application/json; charset=utf-8\r\n',
                configurable: true,
              },
            };
            if (rt === '' || rt === 'text') {
              props.responseText = { value: text, configurable: true };
            }
            Object.defineProperties(xhr, props);
            xhr.dispatchEvent(new Event('readystatechange'));
            xhr.dispatchEvent(new Event('load'));
            xhr.dispatchEvent(new Event('loadend'));
          }, 0);
          return undefined;
        }

        let newBody = null;
        try { newBody = rewriteBody(body, rawUrl); } catch (_) { newBody = null; }
        if (newBody === null) return rawSend.apply(this, arguments);
        const args = Array.prototype.slice.call(arguments);
        args[0] = newBody;
        return rawSend.apply(this, args);
      } catch (e) {
        log('xhr.send fallback', e && e.message);
        return rawSend.apply(this, arguments);
      }
    };
  }

  // ── navigator.sendBeacon ──
  if (navigator.sendBeacon) {
    const rawBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function (url, data) {
      try {
        const rawUrl = String(url);
        if (blockedRule(rawUrl)) return true;
        const newUrl = rewriteUrl(rawUrl);
        let newBody = null;
        try { newBody = rewriteBody(data, rawUrl); } catch (_) { newBody = null; }
        return rawBeacon(newUrl, newBody === null ? data : newBody);
      } catch (e) {
        log('beacon fallback', e && e.message);
        return rawBeacon(url, data);
      }
    };
  }

  // ── WebSocket ──
  if (CONFIG.rewriteWebSocket && window.WebSocket) {
    const RawWS = window.WebSocket;

    const strToBytes = (s) => {
      const out = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c > 0xff) return null;
        out[i] = c;
      }
      return out;
    };

    const rewriteFrame = (data, wsUrl) => {
      if (!CONFIG.rewriteWebSocket || !isRewriteTarget(wsUrl)) return null;
      try {
        if (typeof data === 'string') {
          const asJson = rewriteJsonText(data);
          if (asJson !== null) return asJson;
        }

        let bytes = null;
        if (typeof data === 'string') {
          if (data.length > 16) bytes = strToBytes(data);
        } else if (data && typeof data.byteLength === 'number' && typeof data.slice === 'function') {
          bytes = new Uint8Array(data);
        } else if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(data)) {
          bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        }
        if (!bytes || bytes.length <= 16) return null;

        const td = new TextDecoder('utf-8', { fatal: false });
        const enc = new TextEncoder();

        const newBody = rewriteJsonText(td.decode(bytes.subarray(16)));
        if (newBody !== null) {
          const bodyBytes = enc.encode(newBody);
          const out = new Uint8Array(16 + bodyBytes.length);
          out.set(bytes.subarray(0, 16));
          new DataView(out.buffer).setUint32(0, out.length, false);
          out.set(bodyBytes, 16);
          log('ws danmu frame rewritten', newBody.slice(0, 80));
          return out;
        }

        const wholeNew = rewriteJsonText(td.decode(bytes));
        if (wholeNew !== null) return enc.encode(wholeNew);
        return null;
      } catch (e) {
        log('ws frame error', e && e.message);
        return null;
      }
    };

    const Wrapped = function (url, protocols) {
      const ws = protocols === undefined ? new RawWS(url) : new RawWS(url, protocols);
      const rawSend = ws.send.bind(ws);
      const wsUrl = String(url);
      ws.send = function (data) {
        let next = null;
        try { next = rewriteFrame(data, wsUrl); } catch (_) { next = null; }
        return rawSend(next === null ? data : next);
      };
      return ws;
    };
    Wrapped.prototype = RawWS.prototype;
    for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) Wrapped[k] = RawWS[k];
    window.WebSocket = Wrapped;
  }

  window.__BILI_INVISIBLE__ = {
    version: '2.3.0',
    config: CONFIG,
    targetRoomId: TARGET_ROOM_ID,
    rules: RULES.map((r) => ({ name: r.name, tier: r.tier })),
    set(key, value) {
      if (key in CONFIG) CONFIG[key] = value;
      return CONFIG;
    },
    rewriteObject(obj) {
      return applyRewrites({
        has: (k) => Object.prototype.hasOwnProperty.call(obj, k),
        del: (k) => { delete obj[k]; },
        set: (k, v) => { obj[k] = v; },
        tag: 'manual',
      });
    },
  };
})();
