'use strict';

const assert = require('assert');
const path = require('path');
const vm = require('vm');

const scriptPath = path.resolve(__dirname, '..', 'bili-live-invisible.user.js');
const globalFetchBeforeRequire = globalThis.fetch;

const {
  normalizeUrl,
  rewriteRequestUrl,
  shouldBlockUrl,
  isDanmakuWsUrl,
  rewriteWsAuthFrame,
  install,
} = require(scriptPath);

let passed = 0;
let failed = 0;

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`PASS  ${name}`);
    })
    .catch((err) => {
      failed += 1;
      console.error(`FAIL  ${name}`);
      console.error('     ', err && err.stack ? err.stack : err);
    });
}

function buildFrame({ op = 7, hdrLen = 16, ver = 1, seq = 1, payloadObj, tailBytes = null }) {
  const body =
    payloadObj === undefined ? new Uint8Array(0) : Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const pktLen = hdrLen + body.byteLength;
  const tail = tailBytes ? new Uint8Array(tailBytes) : new Uint8Array(0);
  const out = new Uint8Array(pktLen + tail.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, pktLen, false);
  dv.setUint16(4, hdrLen, false);
  dv.setUint16(6, ver, false);
  dv.setUint32(8, op, false);
  dv.setUint32(12, seq, false);
  if (hdrLen > 16) {
    for (let i = 16; i < hdrLen; i++) out[i] = 0xa0 + (i - 16);
  }
  out.set(body, hdrLen);
  if (tail.byteLength > 0) out.set(tail, pktLen);
  return out;
}

(async () => {
  const BASE = 'https://live.bilibili.com/1024';

  await test('CommonJS require 不污染 globalThis.fetch', () => {
    assert.strictEqual(globalThis.fetch, globalFetchBeforeRequire);
  });

  await test('URL 拦截与边界', () => {
    assert.strictEqual(
      shouldBlockUrl('https://api.live.bilibili.com/xlive/web-room/v1/index/roomEntryAction?room_id=1024', BASE),
      true
    );
    assert.strictEqual(shouldBlockUrl('//api.live.bilibili.com/xlive/web-room/v1/index/roomEntryAction', BASE), true);
    assert.strictEqual(shouldBlockUrl('/xlive/web-room/v1/index/roomEntryAction', BASE), true);
    assert.strictEqual(shouldBlockUrl('https://live-trace.bilibili.com/x25Kn/E', BASE), true);
    assert.strictEqual(shouldBlockUrl('https://api.live.bilibili.com/xlive/rdata-interface/v1/heartbeat/mobileHeartBeat', BASE), true);
    assert.strictEqual(shouldBlockUrl('https://api.live.bilibili.com/xlive/rdata-interface/v1/foo/report', BASE), true);
    assert.strictEqual(shouldBlockUrl('https://api.live.bilibili.com/xlive/open-interface/v1/dm/message_ack?room_id=1024', BASE), true);
    assert.strictEqual(shouldBlockUrl('https://api.live.bilibili.com/xlive/web-room/v1/dM/MsgReport', BASE), true);
    assert.strictEqual(shouldBlockUrl('https://data.bilibili.com/v2/log/web?a=1', BASE), true);
    assert.strictEqual(shouldBlockUrl('https://s1.hdslb.com/bfs/static/log/report', BASE), true);
    assert.strictEqual(shouldBlockUrl('blob:https://live.bilibili.com/uuid-1', BASE), false);
    assert.strictEqual(normalizeUrl('/xlive/open-interface/v2/tracker/conf', BASE), 'https://live.bilibili.com/xlive/open-interface/v2/tracker/conf');
    assert.strictEqual(
      rewriteRequestUrl('https://api.live.bilibili.com/xlive/web-room/v1/index/getInfoByUser?room_id=22014628&from=0&not_mock_enter_effect=1', BASE),
      'https://api.live.bilibili.com/xlive/web-room/v1/index/getInfoByUser?room_id=273022&from=0&not_mock_enter_effect=1'
    );
    assert.strictEqual(
      rewriteRequestUrl('https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?id=22014628', BASE),
      null
    );
  });

  await test('URL 放行边界与 WS 匹配', () => {
    assert.strictEqual(shouldBlockUrl('https://cn-gotcha01.bilivideo.com/live-bvc/123.flv', BASE), false);
    assert.strictEqual(shouldBlockUrl('https://live.bilibili.com/stream/index.m3u8?ts=1', BASE), false);
    assert.strictEqual(shouldBlockUrl('https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?id=1024', BASE), false);
    assert.strictEqual(shouldBlockUrl('https://s1.hdslb.com/bfs/static/log/app.js?v=1', BASE), false);
    assert.strictEqual(isDanmakuWsUrl('wss://zj-cn-live-comet.chat.bilibili.com:2245/sub', BASE), true);
    assert.strictEqual(isDanmakuWsUrl('wss://cn-hnld-ccc-live-tracker-01.chat.bilibili.com/rtc', BASE), false);
  });

  await test('WS op=7 改写、UTF-8、byteOffset、DataView、粘包与扩展头', () => {
    const f1 = buildFrame({ op: 7, payloadObj: { uid: 99887766, roomid: 1024, note: '中文弹幕🎉' } });
    const out1 = rewriteWsAuthFrame(f1);
    const body1 = JSON.parse(Buffer.from(out1.subarray(16)).toString('utf8'));
    assert.strictEqual(body1.uid, 0);
    assert.strictEqual(new DataView(out1.buffer).getUint32(0, false), out1.byteLength);

    const backing = new Uint8Array(f1.byteLength + 16);
    backing.set(f1, 7);
    const sub = new Uint8Array(backing.buffer, 7, f1.byteLength);
    const outSub = rewriteWsAuthFrame(sub);
    assert.strictEqual(JSON.parse(Buffer.from(outSub.subarray(16)).toString('utf8')).uid, 0);

    const dvIn = new DataView(f1.buffer, f1.byteOffset, f1.byteLength);
    const outDv = rewriteWsAuthFrame(dvIn);
    assert.strictEqual(JSON.parse(Buffer.from(outDv.subarray(16)).toString('utf8')).uid, 0);

    const zero = buildFrame({ op: 7, payloadObj: { uid: 0, roomid: 1024 } });
    assert.strictEqual(rewriteWsAuthFrame(zero), zero);

    const tail = Buffer.from([1, 2, 3, 4]);
    const sticky = buildFrame({ op: 7, payloadObj: { uid: 777, roomid: 1024 }, tailBytes: tail });
    const outSticky = rewriteWsAuthFrame(sticky);
    const newLen = new DataView(outSticky.buffer).getUint32(0, false);
    assert.deepStrictEqual(Buffer.from(outSticky.subarray(newLen)), tail);

    const ext = buildFrame({ op: 7, hdrLen: 24, payloadObj: { uid: 888, roomid: 1024 } });
    const outExt = rewriteWsAuthFrame(ext);
    assert.strictEqual(JSON.parse(Buffer.from(outExt.subarray(24)).toString('utf8')).uid, 0);

    // 跨 Realm ArrayBuffer（模拟沙箱与页面主世界分离）必须正常改写且返回 ArrayBuffer
    const crossAb = vm.runInNewContext(
      '(bytes => { const ab = new ArrayBuffer(bytes.length); new Uint8Array(ab).set(bytes); return ab; })'
    )(f1);
    assert.strictEqual(crossAb instanceof ArrayBuffer, false);
    const outCross = rewriteWsAuthFrame(crossAb);
    assert.strictEqual(Object.prototype.toString.call(outCross), '[object ArrayBuffer]');
    assert.strictEqual(JSON.parse(Buffer.from(new Uint8Array(outCross).subarray(16)).toString('utf8')).uid, 0);
  });

  await test('WS 非目标帧透传与畸形包回退', () => {
    const hb = buildFrame({ op: 2, payloadObj: { uid: 123 } });
    assert.strictEqual(rewriteWsAuthFrame(hb), hb);
    assert.strictEqual(rewriteWsAuthFrame('{"uid":123}'), '{"uid":123}');

    const rawBad = new Uint8Array(16 + 5);
    const dv = new DataView(rawBad.buffer);
    dv.setUint32(0, 21, false);
    dv.setUint16(4, 16, false);
    dv.setUint32(8, 7, false);
    rawBad.set(Buffer.from('{bad!'), 16);
    assert.strictEqual(rewriteWsAuthFrame(rawBad), rawBad);
  });

  await test('四通道集成 + fetch(URL) + XHR 单次触发/复用清理 + 幂等', async () => {
    const calls = [];
    class FakeResponse {
      constructor(body, init) {
        this._body = body;
        this.status = (init && init.status) || 200;
      }
      text() { return Promise.resolve(this._body); }
      json() { return Promise.resolve(JSON.parse(this._body)); }
    }
    class FakeRequest {
      constructor(url) { this.url = url; }
    }
    class FakeXHR {
      constructor() {
        this.responseType = '';
        this._listeners = {};
      }
      open(method, url) { this._method = method; this._url = url; this._aborted = false; }
      send(body) { calls.push({ ch: 'xhr', url: this._url, body }); }
      abort() { this._aborted = true; }
      addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
      dispatchEvent(ev) {
        const handler = this['on' + ev.type];
        if (typeof handler === 'function') handler.call(this, ev);
        for (const fn of (this._listeners[ev.type] || [])) fn.call(this, ev);
      }
    }
    Object.defineProperties(FakeXHR.prototype, {
      status: { get() { return 599; }, configurable: true },
      responseText: { get() { return 'proto-sentinel'; }, configurable: true },
    });
    class FakeWS {
      constructor(url) { this.url = url; this.sent = []; }
      send(data) { this.sent.push(data); }
    }

    const fakeWin = {
      location: { href: BASE },
      Response: FakeResponse,
      Request: FakeRequest,
      Event: class { constructor(type) { this.type = type; } },
      ArrayBuffer,
      Blob: class { constructor(parts, opts) { this.parts = parts; this.opts = opts; } },
      XMLHttpRequest: FakeXHR,
      WebSocket: FakeWS,
      navigator: {
        sendBeacon(url, data) {
          calls.push({ ch: 'beacon', url, data });
          return false;
        },
      },
      fetch(input) {
        const url = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url;
        calls.push({ ch: 'fetch', url });
        return Promise.resolve(new FakeResponse('real', { status: 200 }));
      },
    };

    assert.strictEqual(install(fakeWin), true);
    assert.strictEqual(install(fakeWin), false);

    const blockedReq = await fakeWin.fetch(new FakeRequest('https://data.bilibili.com/v2/log/web'));
    assert.strictEqual(await blockedReq.text(), '{"code":0}');

    const blockedUrl = await fakeWin.fetch(new URL('https://live-trace.bilibili.com/x25Kn/E'));
    assert.strictEqual(await blockedUrl.text(), '{"code":0}');
    assert.strictEqual(calls.some((c) => c.ch === 'fetch'), false);

    const okRes = await fakeWin.fetch('https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?id=1024');
    assert.strictEqual(await okRes.text(), 'real');
    const uiRes = await fakeWin.fetch('https://api.live.bilibili.com/xlive/web-room/v1/index/getInfoByUser?room_id=1024&not_mock_enter_effect=1');
    assert.strictEqual(await uiRes.text(), 'real');
    const fetchCalls = calls.filter((c) => c.ch === 'fetch');
    assert.strictEqual(fetchCalls.length, 2);
    assert.strictEqual(fetchCalls[1].url, 'https://api.live.bilibili.com/xlive/web-room/v1/index/getInfoByUser?room_id=273022&not_mock_enter_effect=1');

    const xhr = new fakeWin.XMLHttpRequest();
    xhr.responseType = 'arraybuffer';
    xhr.open('POST', '//live-trace.bilibili.com/x25Kn/E');
    let onloadCount = 0;
    xhr.onload = () => { onloadCount += 1; };
    xhr.send('{}');
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(onloadCount, 1);
    assert(xhr.response instanceof ArrayBuffer);

    xhr.open('GET', 'https://api.live.bilibili.com/xlive/web-room/v1/index/getInfoByUser?room_id=1024');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(xhr, 'status'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(xhr, 'responseText'), false);
    assert.strictEqual(xhr.status, 599);
    assert.strictEqual(xhr.responseText, 'proto-sentinel');
    xhr.send();
    const xhrCalls = calls.filter((c) => c.ch === 'xhr');
    assert.strictEqual(xhrCalls.length, 1);
    assert.strictEqual(xhrCalls[0].url, 'https://api.live.bilibili.com/xlive/web-room/v1/index/getInfoByUser?room_id=273022');

    // 二次被拦复用（json / blob）+ open/abort 竞态取消挂起假响应
    xhr.responseType = 'json';
    xhr.open('POST', 'https://data.bilibili.com/v2/log/web');
    xhr.send('{}');
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(onloadCount, 2);
    assert.deepStrictEqual(xhr.response, { code: 0 });

    xhr.responseType = 'blob';
    xhr.open('POST', 'https://data.bilibili.com/v2/log/web');
    xhr.send('{}');
    xhr.open('GET', 'https://api.live.bilibili.com/xlive/web-room/v1/index/getInfoByUser?room_id=2048');
    xhr.send();
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(onloadCount, 2);
    assert.strictEqual(xhr.status, 599);

    const xhrAbort = new fakeWin.XMLHttpRequest();
    let abortOnload = 0;
    xhrAbort.onload = () => { abortOnload += 1; };
    xhrAbort.open('POST', 'https://live-trace.bilibili.com/x25Kn/E');
    xhrAbort.send('{}');
    xhrAbort.abort();
    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(abortOnload, 0);
    assert.strictEqual(xhrAbort._aborted, true);

    assert.strictEqual(fakeWin.navigator.sendBeacon('https://data.bilibili.com/v2/log/web', 'x'), true);
    assert.strictEqual(fakeWin.navigator.sendBeacon('https://api.live.bilibili.com/safe', 'x'), false);

    const ws = new fakeWin.WebSocket('wss://zj-cn-live-comet.chat.bilibili.com:2245/sub');
    ws.send(buildFrame({ op: 7, payloadObj: { uid: 4242, roomid: 1024 } }));
    const sentBody = JSON.parse(Buffer.from(ws.sent[0].subarray(16)).toString('utf8'));
    assert.strictEqual(sentBody.uid, 0);
  });

  console.log(`\n总计: ${passed + failed} 条，通过 ${passed} 条，失败 ${failed} 条`);
  if (failed > 0) process.exitCode = 1;
})();
