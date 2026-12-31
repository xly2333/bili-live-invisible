// ==UserScript==
// @name         Bilibili Live 隐身观看（含身份字段改写）
// @namespace    local.bili.live.invisible
// @version      2.4.3
// @description  屏蔽进房/心跳/埋点 + getInfoByUser 房号脱敏 + 弹幕 WS op=7 uid=0
// @author       xly2333
// @license      MIT
// @match        https://live.bilibili.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const GUARD = Symbol.for('bili.live.invisible.v241');
  const MOCK_ROOM_ID = '273022';
  const STATIC_RE =
    /\.(?:js|css|png|jpe?g|gif|webp|svg|ico|ttf|woff2?|eot|svga|mp4|m4s|m3u8|wasm|map)(?:[?#]|$)/i;
  const WS_SUB_RE =
    /^wss?:\/\/[a-z0-9.-]*\.chat\.bilibili\.com(?::\d+)?\/sub(?:[?#]|$)/i;
  const BILI_HOST_RE = /(?:^|\.)bilibili\.com$/i;
  const USER_INFO_PATH_RE = /^\/xlive\/(?:web|app)-room\/v\d+\/index\/getInfoByUser(?:\/|$)/i;

  const BLOCK_RES = [
    /^https?:\/\/(?:api\.live|live)\.bilibili\.com\/xlive\/web-room\/v1\/index\/roomEntryAction(?:[?#]|$)/i,
    /^https?:\/\/live-trace\.bilibili\.com\//i,
    /^https?:\/\/(?:api\.live|live)\.bilibili\.com\/.*\/(?:heart[_/-]?beat|userOnlineHeart)(?:[/?#]|$)/i,
    /^https?:\/\/(?:api\.live|live)\.bilibili\.com\/xlive\/open-interface\/v\d+\/(?:tracker\/|dm\/message_ack(?:[?#]|$))/i,
    /^https?:\/\/(?:api\.live|live)\.bilibili\.com\/.*(?:\/report(?:[/?#]|$)|MsgReport)/i,
    /^https?:\/\/data\.bilibili\.com\//i,
    /^https?:\/\/data\.bilivideo\.com\//i,
    /^https?:\/\/rumt-zh\.com\/collect\//i,
  ];

  const HDSLB_LOG_RE = /^https?:\/\/[^/]*hdslb\.com\/.*\/log\//i;
  const enc = new TextEncoder();
  const dec = new TextDecoder('utf-8', { fatal: false });
  const FAKE_XHR_KEYS = [
    'readyState',
    'status',
    'statusText',
    'responseURL',
    'response',
    'responseText',
    'getResponseHeader',
    'getAllResponseHeaders',
  ];

  function baseHref(loc) {
    if (loc && typeof loc.href === 'string' && loc.href) return loc.href;
    if (typeof location !== 'undefined' && location && location.href) return location.href;
    return 'https://live.bilibili.com/';
  }

  function normalizeUrl(raw, base) {
    if (raw == null) return '';
    const s =
      typeof raw === 'object' && typeof raw.href === 'string'
        ? raw.href
        : typeof raw === 'object' && typeof raw.url === 'string'
          ? raw.url
          : String(raw).trim();
    if (!s) return '';
    try {
      return new URL(s, base || baseHref()).href;
    } catch (_) {
      return s;
    }
  }

  function rewriteRequestUrl(raw, base) {
    const u = normalizeUrl(raw, base);
    if (!u) return null;
    try {
      const parsed = new URL(u);
      if (!BILI_HOST_RE.test(parsed.hostname)) return null;
      const sp = parsed.searchParams;
      const isUserInfo = USER_INFO_PATH_RE.test(parsed.pathname) || sp.has('not_mock_enter_effect');
      if (!isUserInfo || !sp.has('room_id') || sp.get('room_id') === MOCK_ROOM_ID) return null;
      sp.set('room_id', MOCK_ROOM_ID);
      return parsed.href;
    } catch (_) {
      return null;
    }
  }

  function shouldBlockUrl(raw, base) {
    const u = normalizeUrl(raw, base);
    if (!u) return false;
    if (BLOCK_RES.some((re) => re.test(u))) return true;
    return HDSLB_LOG_RE.test(u) && !STATIC_RE.test(u);
  }

  function isDanmakuWsUrl(raw, base) {
    const u = normalizeUrl(raw, base);
    if (!u) return false;
    return WS_SUB_RE.test(u.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:'));
  }

  function toView(data) {
    if (!data || typeof data !== 'object') return null;
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(data)) {
      return { view: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), isAB: false };
    }
    const tag = Object.prototype.toString.call(data);
    if (
      tag === '[object ArrayBuffer]' ||
      (typeof data.byteLength === 'number' && typeof data.slice === 'function' && !('buffer' in data))
    ) {
      return { view: new Uint8Array(data), isAB: true };
    }
    return null;
  }

  function rewriteWsAuthFrame(data) {
    const extracted = toView(data);
    if (!extracted) return data;
    const { view, isAB } = extracted;
    if (view.byteLength < 16) return data;

    const dv = new DataView(view.buffer, view.byteOffset, view.byteLength);
    const pktLen = dv.getUint32(0, false);
    const hdrLen = dv.getUint16(4, false);
    const op = dv.getUint32(8, false);
    if (hdrLen < 16 || pktLen < hdrLen || pktLen > view.byteLength || op !== 7) return data;

    let parsed;
    try {
      parsed = JSON.parse(dec.decode(view.subarray(hdrLen, pktLen)));
    } catch (_) {
      return data;
    }
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      !Object.prototype.hasOwnProperty.call(parsed, 'uid') ||
      parsed.uid === 0
    ) {
      return data;
    }

    parsed.uid = 0;
    let body;
    try {
      body = enc.encode(JSON.stringify(parsed));
    } catch (_) {
      return data;
    }

    const newPktLen = hdrLen + body.byteLength;
    const tailLen = view.byteLength - pktLen;
    const out = new Uint8Array(newPktLen + tailLen);
    out.set(view.subarray(0, hdrLen), 0);
    new DataView(out.buffer).setUint32(0, newPktLen, false);
    out.set(body, hdrLen);
    if (tailLen > 0) out.set(view.subarray(pktLen), newPktLen);
    return isAB ? out.buffer : out;
  }

  function okResponse(ResponseCtor) {
    if (typeof ResponseCtor === 'function') {
      return new ResponseCtor('{"code":0}', {
        status: 200,
        statusText: 'OK',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    return {
      status: 200,
      ok: true,
      text: () => Promise.resolve('{"code":0}'),
      json: () => Promise.resolve({ code: 0 }),
    };
  }

  function clearFakeXhr(xhr) {
    for (const k of FAKE_XHR_KEYS) {
      if (Object.prototype.hasOwnProperty.call(xhr, k)) {
        try {
          delete xhr[k];
        } catch (_) {}
      }
    }
  }

  function fireXhrEvent(xhr, EventCtor, name, propName) {
    if (typeof xhr.dispatchEvent === 'function') {
      const ev = typeof EventCtor === 'function' ? new EventCtor(name) : { type: name };
      xhr.dispatchEvent(ev);
      return;
    }
    if (typeof xhr[propName] === 'function') {
      try {
        xhr[propName].call(xhr);
      } catch (_) {}
    }
  }

  function resolveWin(target) {
    if (target && typeof target === 'object') return target;
    if (typeof unsafeWindow !== 'undefined' && unsafeWindow) return unsafeWindow;
    if (typeof window !== 'undefined' && window) return window;
    return globalThis;
  }

  function install(target) {
    const win = resolveWin(target);
    if (!win || typeof win !== 'object' || win[GUARD]) return false;
    win[GUARD] = true;

    if (typeof win.fetch === 'function') {
      const rawFetch = win.fetch;
      const ResponseCtor = win.Response || (typeof Response !== 'undefined' ? Response : null);
      const RequestCtor = win.Request || (typeof Request !== 'undefined' ? Request : null);
      win.fetch = function (input, init) {
        try {
          const base = baseHref(win.location);
          if (shouldBlockUrl(input, base)) {
            return Promise.resolve(okResponse(ResponseCtor));
          }
          const rewritten = rewriteRequestUrl(input, base);
          if (rewritten) {
            const nextInput =
              typeof input === 'object' && input && typeof input.url === 'string' && typeof RequestCtor === 'function'
                ? new RequestCtor(rewritten, input)
                : rewritten;
            const args = Array.prototype.slice.call(arguments);
            args[0] = nextInput;
            return rawFetch.apply(this, args);
          }
        } catch (_) {}
        return rawFetch.apply(this, arguments);
      };
    }

    const XHR = win.XMLHttpRequest;
    if (XHR && XHR.prototype) {
      const rawOpen = XHR.prototype.open;
      const rawSend = XHR.prototype.send;
      const rawAbort = XHR.prototype.abort;
      const cancelPending = (xhr) => {
        xhr.__biliSeq = (xhr.__biliSeq || 0) + 1;
        if (xhr.__biliTimer != null && typeof clearTimeout === 'function') {
          clearTimeout(xhr.__biliTimer);
          xhr.__biliTimer = null;
        }
      };
      if (typeof rawOpen === 'function') {
        XHR.prototype.open = function (method, url) {
          cancelPending(this);
          clearFakeXhr(this);
          const rawStr = url == null ? '' : String(url);
          const rewritten = rewriteRequestUrl(rawStr, baseHref(win.location));
          const finalUrl = rewritten || rawStr;
          this.__biliUrl = finalUrl;
          if (rewritten) {
            const args = Array.prototype.slice.call(arguments);
            args[1] = finalUrl;
            return rawOpen.apply(this, args);
          }
          return rawOpen.apply(this, arguments);
        };
      }
      if (typeof rawAbort === 'function') {
        XHR.prototype.abort = function () {
          cancelPending(this);
          return rawAbort.apply(this, arguments);
        };
      }
      if (typeof rawSend === 'function') {
        XHR.prototype.send = function () {
          try {
            const raw = this.__biliUrl || '';
            if (shouldBlockUrl(raw, baseHref(win.location))) {
              const xhr = this;
              const seq = xhr.__biliSeq || 0;
              const resolved = normalizeUrl(raw, baseHref(win.location));
              const EventCtor = win.Event || (typeof Event !== 'undefined' ? Event : null);
              const BlobCtor = win.Blob || (typeof Blob !== 'undefined' ? Blob : null);
              const AB = win.ArrayBuffer || (typeof ArrayBuffer !== 'undefined' ? ArrayBuffer : null);
              const finish = () => {
                xhr.__biliTimer = null;
                if ((xhr.__biliSeq || 0) !== seq) return;
                const text = '{"code":0}';
                const rt = xhr.responseType || '';
                const resp =
                  rt === 'json'
                    ? { code: 0 }
                    : rt === 'arraybuffer' && AB
                      ? new AB(0)
                      : rt === 'blob' && BlobCtor
                        ? new BlobCtor([text], { type: 'application/json' })
                        : text;
                const props = {
                  readyState: { value: 4, configurable: true },
                  status: { value: 200, configurable: true },
                  statusText: { value: 'OK', configurable: true },
                  responseURL: { value: resolved, configurable: true },
                  response: { value: resp, configurable: true },
                  getResponseHeader: {
                    value: (n) =>
                      String(n || '').toLowerCase() === 'content-type'
                        ? 'application/json; charset=utf-8'
                        : null,
                    configurable: true,
                  },
                  getAllResponseHeaders: {
                    value: () => 'content-type: application/json; charset=utf-8\r\n',
                    configurable: true,
                  },
                };
                if (rt === '' || rt === 'text') props.responseText = { value: text, configurable: true };
                Object.defineProperties(xhr, props);
                fireXhrEvent(xhr, EventCtor, 'readystatechange', 'onreadystatechange');
                fireXhrEvent(xhr, EventCtor, 'load', 'onload');
                fireXhrEvent(xhr, EventCtor, 'loadend', 'onloadend');
              };
              if (typeof setTimeout === 'function') xhr.__biliTimer = setTimeout(finish, 0);
              else finish();
              return undefined;
            }
          } catch (_) {}
          return rawSend.apply(this, arguments);
        };
      }
    }

    const nav = win.navigator;
    if (nav && typeof nav.sendBeacon === 'function') {
      const rawBeacon = nav.sendBeacon.bind(nav);
      nav.sendBeacon = function (url, data) {
        try {
          if (shouldBlockUrl(url, baseHref(win.location))) return true;
        } catch (_) {}
        return rawBeacon(url, data);
      };
    }

    const WS = win.WebSocket;
    if (WS && WS.prototype && typeof WS.prototype.send === 'function') {
      const rawSend = WS.prototype.send;
      WS.prototype.send = function (data) {
        try {
          const u = this && this.url ? this.url : '';
          if (isDanmakuWsUrl(u, baseHref(win.location))) {
            return rawSend.call(this, rewriteWsAuthFrame(data));
          }
        } catch (_) {}
        return rawSend.call(this, data);
      };
    }

    return true;
  }

  const isCommonJs = typeof module !== 'undefined' && module && module.exports;
  if (isCommonJs) {
    module.exports = { normalizeUrl, rewriteRequestUrl, shouldBlockUrl, isDanmakuWsUrl, rewriteWsAuthFrame, install };
  } else {
    install(resolveWin());
  }
})();
