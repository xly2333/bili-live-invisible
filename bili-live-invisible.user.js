// ==UserScript==
// @name         Bilibili 直播隐身观看
// @namespace    https://github.com/xly2333/bili-live-invisible
// @version      3.0.0
// @description  屏蔽直播间统计上报并匿名化弹幕 WebSocket 鉴权载荷
// @match        https://live.bilibili.com/*
// @run-at       document-start
// @grant        none
// @homepageURL  https://github.com/xly2333/bili-live-invisible
// @supportURL   https://github.com/xly2333/bili-live-invisible/issues
// @downloadURL  https://raw.githubusercontent.com/xly2333/bili-live-invisible/main/bili-live-invisible.user.js
// @updateURL    https://raw.githubusercontent.com/xly2333/bili-live-invisible/main/bili-live-invisible.user.js
// ==/UserScript==
(() => {
const VERSION='3.0.0'
const _DC=Object.freeze({enabled:true,blockAnalytics:true,blockHighRisk:false,anonymizeWsAuth:true,rewriteRoomAuth:false,rewriteRoomId:false,maskRoomId:'',debug:false,notifyLateLoad:true})
const _MR = /^\d+$/
function _ivc(key,value){if(key==='maskRoomId'){return typeof value==='string'&&(value===''||_MR.test(value))
}
return typeof value==='boolean'
}
function _nc(input){const base={..._DC}
if(!input||typeof input!=='object'){return base
}
for(const key of Object.keys(_DC)){const val=input[key]
if(_ivc(key,val)){if(key==='maskRoomId'){base.maskRoomId=val
}else{base[key]=val
}}}
return base
}
function _cs(){return{blockedFetch:0,blockedXhr:0,blockedBeacon:0,rewrittenWsAuth:0,skippedCompressedWs:0,skippedNonAuthWs:0,matchedRules:{}}}
const _BH = /(^|\.)bilibili\.com$|(^|\.)bilivideo\.com$/i
const _SA=/\.(?:js|css|woff2?|ttf|otf|eot|svg|png|jpe?g|gif|webp|avif|ico|mp4|m4s|wasm)(?:[?#]|$)/i
const rule=(name,tier,re,deny)=>({name,tier,test:u=>re.test(u)&&(!deny||!deny.test(u))})
const RULES=Object.freeze([rule('bili-data-log', 'analytics', /^https?:\/\/data\.bilibili\.com\//i),rule('bilivideo-data-log', 'analytics', /^https?:\/\/data\.bilivideo\.com\//i),rule('live-trace', 'analytics', /^https?:\/\/live-trace\.bilibili\.com\//i),rule('tracker-conf','analytics',/^https?:\/\/(?:api\.live|live)\.bilibili\.com\/xlive\/open-interface\/v2\/tracker\//i),rule('rum-collect', 'analytics', /^https?:\/\/rumt-zh\.com\/collect\//i),rule('hdslb-log','analytics',/^https?:\/\/[^/]*hdslb\.com\/(?:[^?#]*\/)?log\//i,_SA),rule('x-report-beacon','high-risk',/^https?:\/\/api\.live\.bilibili\.com\/xlive\/rdata-interface\/v1\/.*report/i),rule('msg-report','high-risk',/^https?:\/\/(?:api\.live|live)\.bilibili\.com\/.*\/(?:web-)?msg-report(?:[/?#]|$)/i),rule('heartbeat-http','high-risk',/^https?:\/\/api\.live\.bilibili\.com\/.*\/(?:heart[_-]?beat|userOnlineHeart)(?:[/?#]|$)/i)])
function _eh(rawUrl,baseHref,UrlCtor){if(!rawUrl){return ''
}
const Ctor=UrlCtor||URL
try{const parsed=baseHref?new Ctor(rawUrl,baseHref):new Ctor(rawUrl)
return parsed.hostname.toLowerCase()
}catch{const match = /^wss?:\/\/([^/?#]+)|^https?:\/\/([^/?#]+)/i.exec(rawUrl)
const hostPort=match?match[1]||match[2]||'':''
return hostPort.replace(/:\d+$/, '').toLowerCase()
}}
function _ru(rawUrl,baseHref,UrlCtor){if(!rawUrl){return ''
}
const Ctor=UrlCtor||URL
try{return baseHref?new Ctor(rawUrl,baseHref).href:new Ctor(rawUrl).href
}catch{return rawUrl
}}
function _ib(rawUrl,baseHref,UrlCtor){const hostname=_eh(rawUrl,baseHref,UrlCtor)
return hostname?_BH.test(hostname):false
}
function _mbr(rawUrl,config,baseHref,UrlCtor){if(!config.enabled||(!config.blockAnalytics&&!config.blockHighRisk)){return undefined
}
const resolved=_ru(rawUrl,baseHref,UrlCtor)
for(const item of RULES){if(item.tier==='analytics'&&!config.blockAnalytics){continue
}
if(item.tier==='high-risk'&&!config.blockHighRisk){continue
}
if(item.test(resolved)||item.test(rawUrl)){return item
}}
return undefined
}
const _WK=['roomid','group','key','buvid','protover']
const _RM=['room_id','roomid']
const hasOwn=(o,k)=>Object.prototype.hasOwnProperty.call(o,k)
const u8Ctor=(h)=>h?.Uint8Array||Uint8Array
const viewCtor=(h)=>h?.DataView||DataView
function _pdh(bytes,host){const U8=u8Ctor(host)
const View=viewCtor(host)
if((!(bytes instanceof U8)&&!ArrayBuffer.isView(bytes))||bytes.byteLength < 16){return null
}
const v=new View(bytes.buffer,bytes.byteOffset,bytes.byteLength)
const packetLen=v.getUint32(0,false)
const headerLen=v.getUint16(4,false)
const protoVer=v.getUint16(6,false)
const operation=v.getUint32(8,false)
const seq=v.getUint32(12,false)
if(headerLen!==16||packetLen!==bytes.byteLength){return null
}
return{packetLen,headerLen,protoVer,operation,seq}}
function _rst(store,cfg,allowAuth){let changed=false
if(allowAuth&&cfg.rewriteRoomAuth&&store.has('group')){if(store.get('group')!==''){store.set('group','')
changed=true
}
if(store.has('uid')&&store.get('uid')!=='0'){store.set('uid','0')
changed=true
}}
if(cfg.rewriteRoomId&&cfg.maskRoomId){for(const k of _RM){if(store.has(k)&&store.get(k)!==cfg.maskRoomId){store.set(k,cfg.maskRoomId)
changed=true
}}}
return changed
}
function _rpo(obj,cfg,isWs){let changed=false
const needWsUid=isWs&&cfg.anonymizeWsAuth&&_WK.some(k=>hasOwn(obj,k))
const needAuth=cfg.rewriteRoomAuth&&hasOwn(obj,'group')
if((needWsUid||needAuth)&&hasOwn(obj,'uid')&&obj.uid!==0){obj.uid=0
changed=true
}
if(needAuth&&obj.group!==''){obj.group=''
changed=true
}
if(cfg.rewriteRoomId&&cfg.maskRoomId){for(const k of _RM){if(!hasOwn(obj,k)){continue
}
const next=typeof obj[k]==='number'?Number(cfg.maskRoomId):cfg.maskRoomId
if(obj[k]!==next){obj[k]=next
changed=true
}}}
return changed
}
function _rup(rawUrl,cfg,baseHref,UrlCtor){if(!cfg.enabled||!cfg.rewriteRoomId||!cfg.maskRoomId){return rawUrl
}
if(!_ib(rawUrl,baseHref,UrlCtor)){return rawUrl
}
const Ctor=UrlCtor||URL
try{const parsed=baseHref?new Ctor(rawUrl,baseHref):new Ctor(rawUrl)
const store={has:k=>parsed.searchParams.has(k),get:k=>parsed.searchParams.get(k),set:(k,v)=>parsed.searchParams.set(k,v)}
return _rst(store,cfg,false)?parsed.toString():rawUrl
}catch{return rawUrl
}}
function _rjt(text,cfg,isWs){if (!text || !/^\s*[[{]/.test(text)) {return null
}
try{const parsed=JSON.parse(text)
if(!parsed||typeof parsed!=='object'){return null
}
const items=Array.isArray(parsed)?parsed:[parsed]
let changed=false
for(const item of items){if(item&&typeof item==='object'&&_rpo(item,cfg,isWs)
){changed=true
}}
return changed?JSON.stringify(parsed):null
}catch{return null
}}
function _rft(text,cfg,host){if (!text || !/^[^=&\s]+=/.test(text)) {return null
}
const Params=host.URLSearchParams||URLSearchParams
const params=new Params(text)
return _rst(params,cfg,true)?params.toString():null
}
function _rhb(body,rawUrl,cfg,host){const roomOn=Boolean(cfg.rewriteRoomId&&cfg.maskRoomId)
if(!cfg.enabled||(!cfg.rewriteRoomAuth&&!roomOn)){return null
}
if(!_ib(rawUrl,host.location?.href,host.URL)){return null
}
if(typeof body==='string'){return _rjt(body,cfg,false)??_rft(body,cfg,host)
}
const Params=host.URLSearchParams||URLSearchParams
if(body instanceof Params){return _rst(body,cfg,true)?body:null
}
const Form=host.FormData||FormData
if(typeof Form!=='undefined'&&body instanceof Form){return _rst(body,cfg,true)?body:null
}
return null
}
function toBytes(data,host){const U8=u8Ctor(host)
const Ab=host.ArrayBuffer||ArrayBuffer
if(ArrayBuffer.isView(data)){return new U8(data.buffer,data.byteOffset,data.byteLength)
}
if(data instanceof Ab||data instanceof ArrayBuffer){return new U8(data)
}
if(data&&typeof data==='object'&&typeof(data).byteLength==='number'){return new U8(data)
}
return null
}
function _rfr(bytes,cfg,stats,host,allowUnknownOp){const hdr=_pdh(bytes,host)
if(!hdr){return null
}
if(hdr.protoVer===2||hdr.protoVer===3){stats.skippedCompressedWs+=1
return null
}
if(hdr.operation!==7){if(!allowUnknownOp){stats.skippedNonAuthWs+=1
}
return null
}
if(hdr.protoVer!==0&&hdr.protoVer!==1){return null
}
const text=new(host.TextDecoder||TextDecoder)().decode(bytes.subarray(16))
const next=_rjt(text,cfg,true)
if(next===null){return null
}
const body=new(host.TextEncoder||TextEncoder)().encode(next)
const U8=u8Ctor(host)
const out=new U8(16 + body.byteLength)
out.set(bytes.subarray(0,16),0)
out.set(body,16)
new(viewCtor(host))(out.buffer).setUint32(0,out.byteLength,false)
stats.rewrittenWsAuth+=1
return out
}
function _rwd(data,wsUrl,cfg,stats,host){if(!cfg.enabled||!cfg.anonymizeWsAuth||!_ib(wsUrl,host.location?.href,host.URL)){return null
}
if(typeof host.Blob!=='undefined'&&data instanceof host.Blob){return null
}
if(typeof data==='string'){const json=_rjt(data,cfg,true)
if(json!==null){stats.rewrittenWsAuth+=1
return json
}
if(data.length<=16){return null
}
const bytes=new(u8Ctor(host))(data.length)
for(let i=0;i < data.length;i+=1){const code=data.charCodeAt(i)
if(code > 0xff){return null
}
bytes[i]=code
}
return _rfr(bytes,cfg,stats,host,true)
}
const bytes=toBytes(data,host)
return bytes?_rfr(bytes,cfg,stats,host,false):null
}
const _BB='{"code":0}'
const _BCT = 'application/json; charset=utf-8'
const _BHDR='content-type: ' + _BCT + '\r\n'
const _RK=['mode','credentials','cache','redirect','referrer','referrerPolicy','integrity','keepalive','signal']
const _XP=['readyState','status','statusText','response','responseText','responseURL','getResponseHeader','getAllResponseHeaders']
const baseOf=(c)=>c.host.location?.href
function _ghv(headers,name){if(headers===null||headers===undefined){return ''
}
const target=name.toLowerCase()
const getter=(headers).get
if(typeof getter==='function'){return getter.call(headers,name)??getter.call(headers,target)??''
}
if(Array.isArray(headers)){const hit=headers.find(e=>Array.isArray(e)&&String(e[0]).toLowerCase()===target)
return hit?String(hit[1]??''):''
}
if(typeof headers==='object'){const rec=headers
const key=Object.keys(rec).find(k=>k.toLowerCase()===target)
return key?String(rec[key]??''):''
}
return ''
}
function _sp(o,k,v){try{Object.defineProperty(o,k,{configurable:true,writable:true,value:v})
}catch{}}
const _sps=(o,kv)=>{for(const k of Object.keys(kv)){_sp(o,k,kv[k])
}}
function _cxp(xhr){const rec=xhr
for(const k of _XP){try{delete rec[k]
}catch{}}}
function _lb(ctx,key,ch,rule,url){ctx.stats[key]+=1
ctx.recordRule(rule)
ctx.log(`blocked ${ch}`, rule, url)
}
function _bri(req,init,body,ct,host){const out={method:init?.method??req?.method??'GET',headers:init?.headers??req?.headers}
const reqRec=req
const initRec=init
for(const k of _RK){const val=initRec?.[k]??reqRec?.[k]
if(val!==undefined){out[k]=val
}}
if(body!==undefined&&body!==null){out.body=body
const hasReader=typeof body==='object'&&typeof(body).getReader==='function'
if((ct.includes('stream')||hasReader)&&typeof host.Request==='function'){out.duplex='half'
}}
return out
}
function _rbc(text,ct,cfg,host){const lower=ct.toLowerCase()
if (/^\s*[[{]/.test(text) || lower.includes('application/json')) {return _rjt(text,cfg,false)
}
if (lower.includes('application/x-www-form-urlencoded')) {return _rft(text,cfg,host)
}
return null
}
function _pf(ctx){const origFetch=ctx.host.fetch
if(typeof origFetch!=='function'){return null
}
const callOrig=(input,init)=>origFetch.call(ctx.host,input,init)
ctx.host.fetch=(async(input,init)=>{try{if(!ctx.isActive()){return await callOrig(input,init)
}
const cfg=ctx.getConfig()
const baseHref=baseOf(ctx)
const reqCtor=ctx.host.Request
const isReq=typeof reqCtor==='function'
?input instanceof reqCtor
:typeof input==='object'&&input!==null&&'url' in input
const reqObj=isReq?(input):undefined
const rawUrl=reqObj?reqObj.url:String(input)
const rule=_mbr(rawUrl,cfg,baseHref,ctx.host.URL)
if(rule){_lb(ctx,'blockedFetch','fetch',rule.name,rawUrl)
const Resp=ctx.host.Response||Response
if(typeof Resp==='function'){return new Resp(_BB,{status:200,headers: { 'Content-Type': 'application/json' }})
}
return{ok:true,status:200,statusText:'OK',text:()=>Promise.resolve(_BB),json:()=>Promise.resolve({code:0})}}
const nextUrl=_rup(rawUrl,cfg,baseHref,ctx.host.URL)
const urlChanged=nextUrl!==rawUrl
const hasInitBody=Boolean(init&&'body' in init&&init.body!==null&&init.body!==undefined)
const ct=_ghv(init?.headers??reqObj?.headers,'content-type')
let nextBody=hasInitBody
?(init?.body)
:reqObj?.body
let bodyChanged=false
let reqText
const method=(init?.method??reqObj?.method??'GET').toUpperCase()
const canClone=isReq&&cfg.enabled&&(cfg.rewriteRoomAuth||(cfg.rewriteRoomId&&cfg.maskRoomId))&&method!=='GET'&&method!=='HEAD'&&typeof reqObj?.clone==='function'&&_ib(rawUrl,baseHref,ctx.host.URL)
if(hasInitBody&&nextBody!==null&&nextBody!==undefined){const rewritten=_rhb(nextBody,nextUrl,cfg,ctx.host)
if(rewritten!==null){nextBody=rewritten
bodyChanged=true
}}else if(canClone&&reqObj?.clone){try{reqText=await reqObj.clone().text()
const rewrittenText=_rbc(reqText,ct,cfg,ctx.host)
if(rewrittenText!==null&&rewrittenText!==reqText){nextBody=rewrittenText
bodyChanged=true
}}catch(err){ctx.log('fetch req',err)
}}
if(!urlChanged&&!bodyChanged){return await callOrig(input,init)
}
if(isReq&&!hasInitBody&&urlChanged&&!bodyChanged&&method!=='GET'&&method!=='HEAD'
){if(reqText===undefined){return await callOrig(input,init)
}
nextBody=reqText
}
const mergedInit=_bri(reqObj,init,nextBody,ct,ctx.host)
if(isReq&&!hasInitBody&&typeof ctx.host.Request==='function'){return await callOrig(new ctx.host.Request(nextUrl,mergedInit),undefined)
}
return await callOrig(nextUrl,mergedInit)
}catch(err){ctx.log('fetch',err)
return callOrig(input,init)
}})
return()=>{ctx.host.fetch=origFetch
}}
function _dx(xhr,host,type){const Ev=host.Event||Event
const ev=new Ev(type)
if(typeof xhr.dispatchEvent==='function'){xhr.dispatchEvent(ev)
return
}
const map={readystatechange:xhr.onreadystatechange,load:xhr.onload,loadend:xhr.onloadend}
const fn=map[type]
if(typeof fn==='function'){fn.call(xhr,ev)
}}
function _sbx(xhr,state,ctx,baseHref){const host=ctx.host
const type=xhr.responseType??''
let response=_BB
if(type==='json'){response={code:0}}else if(type==='document'){response=null
}else if(type==='arraybuffer'){response=new(host.ArrayBuffer||ArrayBuffer)(0)
}else if(type==='blob'){response=host.Blob
? new host.Blob([_BB], { type: 'application/json' })
:_BB
}
_sps(xhr,{responseURL:_ru(state.rawUrl,baseHref,host.URL),getResponseHeader:(n)=>(n.toLowerCase()==='content-type'?_BCT:null),getAllResponseHeaders:()=>_BHDR})
state.polluted=true
if(state.timer!==undefined){clearTimeout(state.timer)
}
state.timer=setTimeout(()=>{state.timer=undefined
if(state.aborted||!ctx.isActive()){return
}
_sps(xhr,{readyState:2,status:200,statusText:'OK'})
_dx(xhr,host,'readystatechange')
_sp(xhr,'readyState',3)
_dx(xhr,host,'readystatechange')
_sp(xhr,'readyState',4)
_sp(xhr,'response',response)
if(type===''||type==='text'){_sp(xhr,'responseText',_BB)
}
_dx(xhr,host,'readystatechange')
if(!state.aborted&&ctx.isActive()){_dx(xhr,host,'load')
_dx(xhr,host,'loadend')
}},0)
}
function _px(ctx){const XhrCtor=ctx.host.XMLHttpRequest
if(typeof XhrCtor!=='function'){return null
}
const stateMap=new WeakMap()
const origOpen=XhrCtor.prototype.open
const origSend=XhrCtor.prototype.send
const origAbort=XhrCtor.prototype.abort
XhrCtor.prototype.open=function open(method,url,...rest
){const rawUrl=String(url)
const prev=stateMap.get(this)
if(prev?.timer!==undefined){clearTimeout(prev.timer)
}
if(prev?.polluted){_cxp(this)
}
const state={rawUrl,aborted:false,polluted:false}
stateMap.set(this,state)
try{const nextUrl=ctx.isActive()
?_rup(rawUrl,ctx.getConfig(),baseOf(ctx),ctx.host.URL)
:rawUrl
origOpen.apply(this,[method,nextUrl,...rest])
}catch(err){ctx.log('xhr open',err)
origOpen.apply(this,[method,url,...rest])
}}
XhrCtor.prototype.send=function send(body){try{if(!ctx.isActive()){origSend.call(this,body)
return
}
const cfg=ctx.getConfig()
const baseHref=baseOf(ctx)
const state=stateMap.get(this)??{rawUrl:''}
state.aborted=false
stateMap.set(this,state)
const rule=_mbr(state.rawUrl,cfg,baseHref,ctx.host.URL)
if(rule){_lb(ctx,'blockedXhr','xhr',rule.name,state.rawUrl)
_sbx(this,state,ctx,baseHref)
return
}
const rewritten=_rhb(body,state.rawUrl,cfg,ctx.host)
origSend.call(this,rewritten!==null?rewritten:body)
}catch(err){ctx.log('xhr send',err)
origSend.call(this,body)
}}
XhrCtor.prototype.abort=function abort(){const state=stateMap.get(this)
if(state){if(state.timer!==undefined){clearTimeout(state.timer)
state.timer=undefined
}
state.aborted=true
if(state.polluted){_cxp(this)
state.polluted=false
}}
try{origAbort.call(this)
}catch{}}
return()=>{XhrCtor.prototype.open=origOpen
XhrCtor.prototype.send=origSend
XhrCtor.prototype.abort=origAbort
}}
function _pb(ctx){const nav=ctx.host.navigator
if(!nav||typeof nav.sendBeacon!=='function'){return null
}
const origBeacon=nav.sendBeacon
nav.sendBeacon=(url,data)=>{try{if(!ctx.isActive()){return origBeacon.call(nav,url,data)
}
const cfg=ctx.getConfig()
const rawUrl=String(url)
const baseHref=baseOf(ctx)
const rule=_mbr(rawUrl,cfg,baseHref,ctx.host.URL)
if(rule){_lb(ctx,'blockedBeacon','beacon',rule.name,rawUrl)
return true
}
const nextUrl=_rup(rawUrl,cfg,baseHref,ctx.host.URL)
const rewritten=_rhb(data,nextUrl,cfg,ctx.host)
return origBeacon.call(nav,nextUrl,(rewritten??data))
}catch(err){ctx.log('beacon',err)
return origBeacon.call(nav,url,data)
}}
return()=>{nav.sendBeacon=origBeacon
}}
function _pw(ctx){const OrigWs=ctx.host.WebSocket
if(typeof OrigWs!=='function'){return null
}
const wsUrls=new WeakMap()
const origProtoSend=OrigWs.prototype.send
function _IWS(url,protocols){const resolvedUrl=_ru(String(url),baseOf(ctx),ctx.host.URL)
const ws=protocols!==undefined?new OrigWs(url,protocols):new OrigWs(url)
wsUrls.set(ws,resolvedUrl)
return ws
}
_IWS.prototype=OrigWs.prototype
for(const key of['CONNECTING','OPEN','CLOSING','CLOSED']){_sp(_IWS,key,OrigWs[key])
}
OrigWs.prototype.send=function send(data){try{if(!ctx.isActive()){origProtoSend.call(this,data)
return
}
const rawWsUrl=String((this).url||'')
const wsUrl=wsUrls.get(this)||_ru(rawWsUrl,baseOf(ctx),ctx.host.URL)
const next=_rwd(data,wsUrl,ctx.getConfig(),ctx.stats,ctx.host)
origProtoSend.call(this,next??data)
}catch(err){ctx.log('ws',err)
origProtoSend.call(this,data)
}}
ctx.host.WebSocket=_IWS
return()=>{ctx.host.WebSocket=OrigWs
OrigWs.prototype.send=origProtoSend
}}
const _ctls=new WeakMap()
function resolveHostWindow(win){if(win&&typeof win==='object'){return win
}
return typeof globalThis!=='undefined'?(globalThis):{}}
function installInvisible(win,initialConfig,options){const host=resolveHostWindow(win)
if(options?.earlyMark){host.__BILI_INVISIBLE_EARLY__=true
}
const existing=_ctls.get(host)
if(existing?.active){existing.config=_nc({...existing.config,...initialConfig})
host.__BILI_INVISIBLE__=existing.api
return existing.api
}
const config=_nc(initialConfig)
const stats=_cs()
const unpatchers=[]
const controller={api:{},config,stats,active:true,unpatchers}
const readyState=host.document?.readyState
if(!options?.earlyMark&&config.notifyLateLoad&&!host.__BILI_INVISIBLE_EARLY__&&(readyState==='interactive'||readyState==='complete')
){host.console?.warn?.('[bili-live-invisible] Installed after document ready; early analytics calls may have fired.')
}
const ctx={host,getConfig:()=>controller.config,isActive:()=>controller.active,stats,log:(...args)=>{if(controller.config.debug){host.console?.log?.('[bili-live-invisible]',...args)
}},recordRule:(name)=>{stats.matchedRules[name]=(stats.matchedRules[name]??0)+ 1
}}
for(const cleanup of[_pf(ctx),_px(ctx),_pb(ctx),_pw(ctx)]){if(cleanup){unpatchers.push(cleanup)
}}
const api={version:VERSION,getConfig:()=>({...controller.config}),set:(key,value)=>{if(!_ivc(key,value)){return false
}
if(key==='maskRoomId'){controller.config.maskRoomId=value
}else{controller.config[key]=value
}
return true
},getStats:()=>({...stats,matchedRules:{...stats.matchedRules}}),rules:RULES.map(r=>({name:r.name,tier:r.tier})),reload:nextConfig=>{controller.config=_nc({...controller.config,...nextConfig})
},uninstall:()=>{if(!controller.active){return
}
controller.active=false
while(unpatchers.length > 0){unpatchers.pop()?.()
}
_ctls.delete(host)
delete host.__BILI_INVISIBLE__
}}
controller.api=api
_ctls.set(host,controller)
host.__BILI_INVISIBLE__=api
return api
}
function _ri(win,nextConfig,options){const host=resolveHostWindow(win)
const existing=_ctls.get(host)
if(existing?.active){existing.api.reload(nextConfig)
return existing.api
}
return installInvisible(host,nextConfig,options)
}
function _ui(win){_ctls.get(resolveHostWindow(win))?.api.uninstall()
}
installInvisible(window,undefined,{earlyMark:true,source:'userscript'})
})()
