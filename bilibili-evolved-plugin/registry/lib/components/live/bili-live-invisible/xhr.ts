import type { ChannelContext } from './channels'
import { BLOCKED_BODY, drain, record, replace } from './channels'
import type { InvisibleConfig } from './config'
import { rewriteHttpBody, rewriteUrlParams } from './protocol'
import { matchBlockRule, resolveUrl } from './rules'

interface State {
  raw: string
  url: string
  cfg: InvisibleConfig
  sync: boolean
  phase: 'opened' | 'sent' | 'mockActive' | 'done' | 'aborted'
  step: number
  type?: string
  timer?: ReturnType<typeof setTimeout>
  ref?: WeakRef<XMLHttpRequest>
  undo: ChannelContext['undo']
}

const mime = 'application/json; charset=utf-8'

export function patchXhr(ctx: ChannelContext): void {
  const { host } = ctx
  const proto = host.XMLHttpRequest?.prototype
  if (!proto) return
  const { open, send, abort, setRequestHeader } = proto
  let detached = false
  const states = new WeakMap<XMLHttpRequest, State>()
  const tracked = new Set<WeakRef<XMLHttpRequest>>()
  const collected = new FinalizationRegistry<WeakRef<XMLHttpRequest>>(ref => tracked.delete(ref))

  // Keep method ownership separate from the mock response. Releasing the
  // controller clears response getters but must not unlock native OPENED.
  const guards = new WeakMap<XMLHttpRequest, Pick<State, 'undo'>>()
  function release(xhr: XMLHttpRequest) {
    const guard = guards.get(xhr)
    if (guard) drain(guard.undo)
    guards.delete(xhr)
  }
  function protect(xhr: XMLHttpRequest) {
    if (guards.has(xhr)) return
    if (Object.hasOwn(xhr, 'open') || Object.hasOwn(xhr, 'send')) invalidSend()
    const guard = { undo: [] }
    guards.set(xhr, guard)
    try {
      replace(guard, xhr, 'open', openOnce)
      replace(guard, xhr, 'send', sendOnce)
      if (typeof setRequestHeader === 'function' && !Object.hasOwn(xhr, 'setRequestHeader')) {
        replace(guard, xhr, 'setRequestHeader', header)
      }
    } catch (error) {
      release(xhr)
      throw error
    }
  }

  function track(xhr: XMLHttpRequest, state: State) {
    if (state.ref) return
    state.ref = new WeakRef(xhr)
    tracked.add(state.ref)
    collected.register(xhr, state.ref, state.ref)
  }

  function clear(state?: State) {
    if (!state) return
    if (state.timer !== undefined) clearTimeout(state.timer)
    if (state.ref) {
      tracked.delete(state.ref)
      collected.unregister(state.ref)
      state.ref = undefined
    }
    drain(state.undo)
  }

  function fire(xhr: XMLHttpRequest, state: State, name = 'readystatechange') {
    xhr.dispatchEvent(new (host.Event || Event)(name))
    return states.get(xhr) === state && !!state.ref
  }

  function simulate(xhr: XMLHttpRequest, state: State, name: string) {
    // Reserve every property before committing to the mock. A failed reservation
    // rolls back without scheduling events or counting a block.
    void xhr.responseType // Fail before commitment if the host rejects access.
    let response: unknown = null
    const ready = () => state.step >= 2 && state.phase !== 'aborted' && !failed
    let failed = false
    const getters: Record<string, () => unknown> = {
      readyState: () => state.step,
      status: () => ready() ? 200 : 0,
      statusText: () => ready() ? 'OK' : '',
      responseXML: () => {
        if (xhr.responseType && xhr.responseType !== 'document') invalidSend()
        return null
      },
      responseURL: () => ready() ? state.raw : '',
      response: () => ready() && state.step === 4 ? response :
        !xhr.responseType || xhr.responseType === 'text' ? '' : null,
      getResponseHeader: () => (key: string) => ready() && key.toLowerCase() === 'content-type' ? mime : null,
      getAllResponseHeaders: () => () => ready() ? 'content-type: ' + mime + '\r\n' : '',
    }
    const text = () => {
      if (xhr.responseType && xhr.responseType !== 'text') {
        throw new (host.DOMException || DOMException)('Not text', 'InvalidStateError')
      }
      return ready() && state.step === 4 ? BLOCKED_BODY : ''
    }
    function reserve(key: string, get: () => unknown) {
      const before = Object.getOwnPropertyDescriptor(xhr, key)
      Object.defineProperty(xhr, key, { get, configurable: true })
      const restore = () => {
        if (Object.getOwnPropertyDescriptor(xhr, key)?.get !== get) return
        if (before) Object.defineProperty(xhr, key, before)
        else Reflect.deleteProperty(xhr, key)
      }
      state.undo.push(restore)
      return restore
    }
    for (const [key, get] of Object.entries(getters)) reserve(key, get)
    const restoreText = reserve('responseText', text)

    protect(xhr)
    track(xhr, state)
    state.phase = 'mockActive'
    const run = () => {
      const current = () => states.get(xhr) === state && state.phase === 'mockActive'
      if (!current()) return
      for (const step of [2, 3]) {
        state.step = step
        if (!fire(xhr, state) || !current()) return
      }
      try {
        const type = xhr.responseType
        response = type === 'json' ? { code: 0 } : type === 'document' ? null :
          type === 'arraybuffer' ? new (host.TextEncoder || TextEncoder)().encode(BLOCKED_BODY).buffer :
          type === 'blob' ? new (host.Blob || Blob)([BLOCKED_BODY], { type: mime }) : BLOCKED_BODY
        // Once document mode is final, native responseText already rejects.
        if (type === 'document') restoreText()
      } catch {
        failed = true
      }
      state.step = 4
      state.phase = 'done'
      if (fire(xhr, state) && state.step && fire(xhr, state, failed ? 'error' : 'load') && state.step) fire(xhr, state, 'loadend')
    }
    if (!state.sync) state.timer = setTimeout(run, 0)
    record(ctx, 'blockedXhr', name)
    if (state.sync) run()
  }

  function openOnce(this: XMLHttpRequest, ...args: Parameters<typeof open>) {
    const previous = states.get(this)
    let pending: State | undefined
    const guarded = guards.has(this)
    // A controller installed after teardown owns the next open. Temporarily
    // unshadow its methods and restore our guard if native validation fails.
    if (detached && guarded && proto!.open !== open && Object.isExtensible(this) &&
        Object.getOwnPropertyDescriptor(this, 'open')?.value === openOnce &&
        Object.getOwnPropertyDescriptor(this, 'send')?.value === sendOnce) {
      release(this)
      states.delete(this)
      try {
        return proto!.open.apply(this, args)
      } catch (error) {
        if (previous) states.set(this, previous)
        protect(this)
        throw error
      }
    }
    if (ctx.enabled()) {
      try {
        const cfg = ctx.getConfig()
        const raw = resolveUrl(String(args[1]), host.location?.href, host.URL)
        const url = rewriteUrlParams(raw, cfg, undefined, host.URL)
        if (url !== raw) protect(this)
        pending = { raw, url, cfg, sync: args.length >= 3 && !Boolean(args[2]),
          phase: 'opened', step: 1, undo: [] }
        if (url !== raw) args[1] = url
      } catch { /* Native open handles invalid URLs. */ }
    }
    // A synchronous OPENED event can send or reopen before native open returns.
    if (pending) {
      states.set(this, pending)
      track(this, pending)
    } else states.delete(this)
    let result
    try {
      result = open.apply(this, args)
    } catch (error) {
      if (states.get(this) === pending) {
        clear(pending)
        if (!guarded) release(this)
        if (previous) states.set(this, previous)
        else states.delete(this)
      }
      throw error
    }
    clear(previous)
    if (states.get(this) === pending) {
      if (!pending || (pending.phase === 'opened' && pending.raw === pending.url)) release(this)
      // Native state stayed OPENED throughout the previous mock.
      if (previous && previous.step !== 1) {
        this.dispatchEvent(new (host.Event || Event)('readystatechange'))
      }
    }
    return result
  }
  replace(ctx, proto, 'open', openOnce)
  function header(this: XMLHttpRequest, key: string, value: string) {
    const state = states.get(this)
    if (state && state.phase !== 'opened') invalidSend()
    const result = setRequestHeader.call(this, key, value)
    if (state && /^content-type$/i.test(key)) state.type = value
    return result
  }
  if (typeof setRequestHeader === 'function') replace(ctx, proto, 'setRequestHeader', header)

  function invalidSend(): never {
    throw new (host.DOMException || DOMException)('Not opened', 'InvalidStateError')
  }
  function sendOnce(this: XMLHttpRequest, ...args: Parameters<typeof send>) {
    const state = states.get(this)
    if (!state) return send.apply(this, args)
    if (state.phase !== 'opened') invalidSend()
    state.phase = 'sent'
    const { raw, cfg } = state
    if (ctx.inRoom()) {
      const rule = matchBlockRule(raw, cfg, undefined, host.URL)
      if (rule) {
        try {
          simulate(this, state, rule.name)
          return
        } catch (error) {
          if (state.phase !== 'sent') throw error
          clear(state)
        }
      }
    }
    if (ctx.inRoom() || state.url !== raw) {
      try {
        args[0] = rewriteHttpBody(args[0], raw, cfg, host, state.type) ?? args[0]
      } catch { /* Preserve opaque bodies. */ }
    }
    try {
      const result = send.apply(this, args)
      clear(state)
      if (states.get(this) === state) release(this)
      return result
    } catch (error) {
      state.phase = 'opened'
      throw error
    }
  }
  replace(ctx, proto, 'send', sendOnce)

  replace(ctx, proto, 'abort', function (this: XMLHttpRequest) {
    const state = states.get(this)
    if (!state || state.phase === 'sent' || state.phase === 'opened') return abort.call(this)
    if (state.phase === 'aborted') return
    if (state.timer !== undefined) clearTimeout(state.timer)
    const pending = state.phase === 'mockActive'
    state.phase = 'aborted'
    if (pending) {
      state.step = 4
      for (const event of ['readystatechange', 'abort', 'loadend']) {
        if (!fire(this, state, event)) return
      }
    }
    // Reuse reserved getters even if the caller has since sealed the instance.
    state.step = 0
  })

  ctx.undo.push(() => {
    detached = true
    for (const ref of tracked) {
      const xhr = ref.deref()
      if (!xhr) continue
      const state = states.get(xhr)
      clear(state)
      if (state && state.phase !== 'opened') state.phase = 'aborted'
    }
    tracked.clear()
  })
}
