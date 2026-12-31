import {
  Agent,
  type Response as UndiciResponse,
  fetch as undiciFetch,
} from "undici"

const DELTA_SECONDS = /^\d+$/
const IP_LITERAL = /^[\d.]+$|:/

/**
 * Node-only (undici), same as `decision/transport`, which the router already
 * reaches. Uses no `node:` import of its own (the Edge-graph guard flags it).
 * Deliberately NOT re-exported from the utils index: import the
 * `@chatbotx.io/utils/net/pinned-fetch` subpath in server-only code (AGENTS.md
 * invariant 25).
 */

/**
 * A dispatcher whose sockets always connect to `address` (an already
 * SSRF-validated public IP) while TLS SNI and the HTTP Host header keep the
 * original hostname — so a second, attacker-influenced DNS lookup at connect
 * time (DNS rebinding) can never redirect the request to a private address.
 *
 * The pin is a `lookup` function, not `connect.host`: undici's connector
 * spreads the connect options and then overwrites `host` with the request
 * hostname, but passes `lookup` through to `net.connect` / `tls.connect`.
 */
export const createPinnedDispatcher = (
  address: string,
  hostname: string,
  connectTimeoutMs?: number,
): Agent => {
  const family = address.includes(":") ? 6 : 4
  const lookup = (
    _hostname: string,
    options: { all?: boolean },
    callback: (
      error: Error | null,
      address: string | Array<{ address: string; family: number }>,
      family?: number,
    ) => void,
  ): void => {
    if (options.all) {
      callback(null, [{ address, family }])
      return
    }
    callback(null, address, family)
  }
  return new Agent({
    connect: {
      lookup,
      ...(connectTimeoutMs === undefined ? {} : { timeout: connectTimeoutMs }),
      // SNI must be a DNS name; an IP literal is dialled as-is.
      ...(IP_LITERAL.test(hostname) ? {} : { servername: hostname }),
    },
  })
}

/** Wraps an undici response as a platform `Response`. */
export const toWebResponse = (
  response: UndiciResponse,
  onSettled?: () => void,
): Response => {
  const headers = new Headers()
  response.headers.forEach((value, key) => {
    headers.append(key, value)
  })
  const reader = response.body?.getReader()
  const body = reader
    ? new ReadableStream<Uint8Array>({
        async cancel(reason) {
          try {
            await reader.cancel(reason)
          } finally {
            onSettled?.()
          }
        },
        async pull(controller) {
          try {
            const { done, value } = await reader.read()
            if (done) {
              controller.close()
              onSettled?.()
              return
            }
            if (!(value instanceof Uint8Array)) {
              controller.error(new Error("Pinned fetch returned invalid body"))
              onSettled?.()
              return
            }
            controller.enqueue(value)
          } catch (error) {
            onSettled?.()
            throw error
          }
        },
      })
    : null

  if (!reader) {
    onSettled?.()
  }

  return new Response(body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  })
}

/**
 * GETs `url` over a connection pinned to `address`, never following
 * redirects. The dispatcher is closed (once) when the body is fully read or
 * cancelled, or when the request fails or is aborted.
 */
export const pinnedGet = async (input: {
  address: string
  headers?: Record<string, string>
  signal?: AbortSignal
  url: string
}): Promise<Response> => {
  const dispatcher = createPinnedDispatcher(
    input.address,
    new URL(input.url).hostname,
  )
  let isClosed = false
  const dispose = (): void => {
    if (isClosed) {
      return
    }
    isClosed = true
    input.signal?.removeEventListener("abort", dispose)
    dispatcher.close().catch(() => undefined)
  }
  input.signal?.addEventListener("abort", dispose, { once: true })
  try {
    const response = await undiciFetch(input.url, {
      dispatcher,
      headers: input.headers,
      method: "GET",
      redirect: "manual",
      signal: input.signal,
    })
    // Close the per-request pool once the body is consumed or abandoned.
    return toWebResponse(response, dispose)
  } catch (error) {
    dispose()
    throw error
  }
}

/** Connect-phase failures: nothing was sent, so the request can safely go to the next address. */
const CONNECT_FAILURE_CODES = new Set([
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
])

/** Bounds the fallback loop when a host resolves to many addresses; the caller's signal bounds the time. */
const MAX_PINNED_ADDRESS_ATTEMPTS = 4

/** The `code` undici puts on the `cause` of a failed request (for example `ECONNREFUSED`), if any. */
export const errorCauseCode = (error: unknown): string | undefined => {
  const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code
  return typeof code === "string" ? code : undefined
}

const isConnectFailure = (error: unknown): boolean => {
  const code = errorCauseCode(error)
  return code !== undefined && CONNECT_FAILURE_CODES.has(code)
}

/** `Retry-After` as seconds from now: a delta-seconds value or an HTTP date; `null` when absent or unusable. */
export const parseRetryAfterSeconds = (
  value: string | null,
  now: Date = new Date(),
): number | null => {
  if (!value) {
    return null
  }
  const trimmed = value.trim()
  if (DELTA_SECONDS.test(trimmed)) {
    return Number(trimmed)
  }
  const dateMs = Date.parse(trimmed)
  return Number.isNaN(dateMs)
    ? null
    : Math.max(0, Math.ceil((dateMs - now.getTime()) / 1000))
}

export type PinnedPostResult = {
  /** `Retry-After` of the response, in seconds; `null` when absent or unusable. */
  retryAfterSeconds: number | null
  status: number
  /** `Location` of a redirect answer (never followed); `null` when absent. */
  location: string | null
}

const postOnce = async (input: {
  address: string
  body: string
  connectTimeoutMs?: number
  headers?: Record<string, string>
  signal?: AbortSignal
  url: string
}): Promise<PinnedPostResult> => {
  const dispatcher = createPinnedDispatcher(
    input.address,
    new URL(input.url).hostname,
    input.connectTimeoutMs,
  )
  try {
    const response = await undiciFetch(input.url, {
      body: input.body,
      dispatcher,
      headers: input.headers,
      method: "POST",
      redirect: "manual",
      signal: input.signal,
    })
    await response.body?.cancel()
    return {
      status: response.status,
      retryAfterSeconds: parseRetryAfterSeconds(
        response.headers.get("retry-after"),
      ),
      location: response.headers.get("location"),
    }
  } finally {
    dispatcher.close().catch(() => undefined)
  }
}

/**
 * Runs `attempt` for each address in order (at most
 * `MAX_PINNED_ADDRESS_ATTEMPTS`). Only a connect-phase failure moves on to the
 * next address (nothing was sent, so no duplicate); any answer, a timeout after
 * connecting or an abort is final.
 */
export const withAddressFallback = async <T>(
  addresses: readonly string[],
  signal: AbortSignal | undefined,
  attempt: (address: string) => Promise<T>,
): Promise<T> => {
  let lastError: unknown = new Error("At least one address is needed")
  for (const address of addresses.slice(0, MAX_PINNED_ADDRESS_ATTEMPTS)) {
    try {
      return await attempt(address)
    } catch (error) {
      lastError = error
      if (!isConnectFailure(error) || signal?.aborted) {
        throw error
      }
    }
  }
  throw lastError
}

/**
 * POSTs `body` to `url` over a connection pinned to an already SSRF-validated
 * public IP, never following redirects. `addresses` are tried as described at
 * `withAddressFallback`. The response body is not needed by callers, so it is
 * drained and the dispatcher closed here.
 */
export const pinnedPost = async (input: {
  addresses: readonly string[]
  body: string
  /** Time allowed to establish the TCP/TLS connection, per address. */
  connectTimeoutMs?: number
  headers?: Record<string, string>
  signal?: AbortSignal
  url: string
}): Promise<PinnedPostResult> => {
  const { addresses, ...request } = input
  return await withAddressFallback(addresses, input.signal, (address) =>
    postOnce({ ...request, address }),
  )
}
