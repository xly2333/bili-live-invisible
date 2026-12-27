import type { ChannelContext } from './channels'
import { BLOCKED_BODY, blocked, record, replace } from './channels'
import { rewriteHttpBody, rewriteText, rewriteUrlParams } from './protocol'
import { isBiliHost, resolveUrl } from './rules'

type Args = Parameters<typeof fetch>
type Init = RequestInit & { duplex?: 'half' }

// Read only Web IDL members, including inherited and non-enumerable options.
function snapshot(init?: Init, req?: Request): Init {
  const copy: Init = {}
  for (const key of [
    'method', 'headers', 'mode', 'credentials', 'cache', 'redirect', 'referrer', 'referrerPolicy',
    'integrity', 'keepalive', 'signal', 'priority', 'duplex', 'window', 'attributionReporting',
    'browsingTopics', 'body',
  ]) {
    let value = init == null ? undefined : Reflect.get(init, key)
    if (value === undefined && req && key !== 'body') value = Reflect.get(req, key)
    if (value !== undefined) Reflect.set(copy, key, value)
  }
  return copy
}

// Request exposes even a string body as a stream. Probe only a small, already
// available text body. Never wait for another turn of the producer or drain it.
async function availableText(req: Request): Promise<string | undefined> {
  const reader = req.clone().body!.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  // Allow the clone's tee and cross-realm promises to settle, without a timer
  // (background tabs can throttle timers for seconds).
  const deadline = (async () => {
    for (let i = 0; i < 32; i++) await Promise.resolve()
    return undefined
  })()
  let size = 0
  let text = ''
  try {
    for (let i = 0; i < 8; i++) {
      const chunk = await Promise.race([reader.read(), deadline])
      if (!chunk) return
      if (chunk.done) {
        text += decoder.decode()
        // Keep the original JSON prefix, but exclude a BOM from the first form key.
        return /^\s*[[{]/.test(text) ? text : text.replace(/^\uFEFF/, '')
      }
      size += chunk.value.byteLength
      if (size > 65536) return
      text += decoder.decode(chunk.value, { stream: true })
    }
  } catch {
    // Invalid UTF-8 is opaque data. Keep the transferred request intact.
    return undefined
  } finally {
    void reader.cancel().catch(() => {})
  }
}

function checkAbort(signal: AbortSignal) {
  if (signal.aborted) throw signal.reason === undefined ? new DOMException('Aborted', 'AbortError') : signal.reason
}

export function patchFetch(ctx: ChannelContext): void {
  const { host } = ctx
  const send = host.fetch
  if (!send) return

  function prepare(args: Args): Args | Promise<Response> {
    const [input, init] = args
    const req = host.Request && input instanceof host.Request ? input : undefined
    let raw: string
    try { raw = req?.url ?? String(input) } catch { return args }
    const base = host.location?.href
    const cfg = ctx.getConfig()
    const rule = blocked(ctx, raw)
    const Native = host.Request || Request
    if (rule) {
      // The native constructor validates the method, signal and body and transfers ownership.
      const request = new Native(req ?? resolveUrl(raw, base, host.URL), init)
      return Promise.resolve().then(() => {
        checkAbort(request.signal)
        const response = new (host.Response || Response)(BLOCKED_BODY, {
          headers: { 'Content-Type': 'application/json' },
        })
        record(ctx, 'blockedFetch', rule.name)
        return response
      })
    }
    if (!(cfg.rewriteRoomAuth || (cfg.rewriteRoomId && cfg.maskRoomId)) ||
        !isBiliHost(raw, base, host.URL)) return args

    const options = snapshot(init)
    const url = rewriteUrlParams(raw, cfg, base, host.URL)
    const headers = options.headers === undefined ? req?.headers :
      (options.headers = new (host.Headers || Headers)(options.headers))
    const type = headers?.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (options.body != null || !req?.body) {
      const body = options.body
      if (body && 'getReader' in Object(body)) return [input, options]
      const changed = rewriteHttpBody(body, raw, cfg, host, type)
      if (changed !== null) options.body = changed
      if (url === raw) return [input, options]
      return [url, req ? snapshot(options, req) : options]
    }

    // Never pass req.body as BodyInit. Even replayable bytes would become a stream.
    if (!type || !/^(?:text\/|application\/json$|.+\+json$|application\/x-www-form-urlencoded$)/.test(type)) {
      return init == null ? args : [req, options]
    }
    if (req.bodyUsed || req.body.locked) return [new Native(req, options)]
    // Validate IDL options and body constraints on an independent string. A
    // rejected method, mode or signal must never tee the caller's stream.
    if (init != null) {
      new Native(raw, { method: req.method, mode: req.mode, cache: req.cache, ...options, body: '' })
    }
    // Transfer synchronously after starting the bounded probe, never before.
    const probe = availableText(req)
    const owned = new Native(req, options)
    const saved = snapshot(undefined, owned)
    if (options.priority !== undefined) saved.priority = options.priority
    if (options.signal === null) saved.signal = null
    for (const key of ['attributionReporting', 'browsingTopics']) {
      if (key in options) Reflect.set(saved, key, Reflect.get(options, key))
    }
    return probe.then(text => {
      checkAbort(owned.signal)
      const body = text === undefined ? null : rewriteText(text, cfg, host, type)
      if (body == null) return send!.call(host, owned)
      saved.body = body
      return send!.call(host, url, saved)
    })
  }

  const wrapped: typeof fetch = function (...args) {
    if (!ctx.enabled()) return send.apply(host, args)
    let next: Args | Promise<Response>
    try {
      next = prepare(args)
    } catch (error) {
      return Promise.reject(error)
    }
    return Array.isArray(next) ? send.apply(host, next) : next
  }
  replace(ctx, host, 'fetch', wrapped)
}
