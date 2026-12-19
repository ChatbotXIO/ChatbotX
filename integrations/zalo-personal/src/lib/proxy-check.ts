import { request as httpRequest } from "node:http"
import { request as httpsRequest } from "node:https"
import { isIP, type Socket } from "node:net"
import { connect as tlsConnect } from "node:tls"
import type { ZaloPersonalAuthValue } from "../schema"
import {
  parseZaloProxyUrl,
  pickWorkingZaloProxy,
  readZaloProxyUrls,
  type ZaloProxyFailover,
  zaloActiveProxyIndex,
  zaloProxyPort,
} from "./proxy"

/**
 * Node-only (raw `CONNECT` and TLS): exported through the package's
 * `./proxy-check` subpath, never from its index, which the builder's router
 * graph reaches (AGENTS.md invariant 25).
 */

/** Why a proxy test failed. */
export type ZaloProxyTestFailure =
  /** Not an `http(s)://host:port` URL. */
  | "invalidUrl"
  /** Nothing answers at the proxy's address. */
  | "unreachable"
  /** The proxy asked for a user name and password, or refused them (407). */
  | "authFailed"
  /** The proxy answered but would not open a tunnel to Zalo. */
  | "rejected"
  /** The tunnel opened but Zalo did not answer through it. */
  | "zaloUnreachable"
  | "timeout"

export type ZaloProxyTestResult =
  | { ok: true; latencyMs: number }
  | { ok: false; reason: ZaloProxyTestFailure }

const ZALO_TEST_HOST = "id.zalo.me"
const ZALO_TEST_PORT = 443
const DEFAULT_TEST_TIMEOUT_MS = 10_000

class ProxyTestFailure extends Error {
  readonly reason: ZaloProxyTestFailure
  constructor(reason: ZaloProxyTestFailure) {
    super(reason)
    this.reason = reason
  }
}

const proxyAuthorizationHeader = (url: URL): Record<string, string> => {
  if (!(url.username || url.password)) {
    return {}
  }
  const credentials = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`
  return {
    "proxy-authorization": `Basic ${Buffer.from(credentials).toString("base64")}`,
  }
}

/** Asks the proxy for a tunnel to `target`; resolves with the open socket. */
const openTunnel = (
  proxyUrl: URL,
  target: { host: string; port: number },
  signal: AbortSignal,
): Promise<Socket> =>
  new Promise<Socket>((resolve, reject) => {
    const request = (
      proxyUrl.protocol === "https:" ? httpsRequest : httpRequest
    )({
      host: proxyUrl.hostname.replace(/^\[|\]$/g, ""),
      port: zaloProxyPort(proxyUrl),
      method: "CONNECT",
      path: `${target.host}:${target.port}`,
      headers: {
        host: `${target.host}:${target.port}`,
        ...proxyAuthorizationHeader(proxyUrl),
      },
      signal,
      agent: false,
    })
    request.once("connect", (response, socket) => {
      if (response.statusCode === 200) {
        resolve(socket)
        return
      }
      socket.destroy()
      reject(
        new ProxyTestFailure(
          response.statusCode === 407 ? "authFailed" : "rejected",
        ),
      )
    })
    // A plain HTTP answer instead of a tunnel: not a forward proxy (or one
    // that refused `CONNECT` in an ordinary response).
    request.once("response", (response) => {
      response.resume()
      reject(
        new ProxyTestFailure(
          response.statusCode === 407 ? "authFailed" : "rejected",
        ),
      )
    })
    request.once("error", (error) => {
      reject(
        signal.aborted
          ? new ProxyTestFailure("timeout")
          : new ProxyTestFailure(
              error instanceof ProxyTestFailure ? error.reason : "unreachable",
            ),
      )
    })
    request.end()
  })

/** A verified TLS handshake with the target over the tunnel: Zalo answered. */
const handshake = (
  socket: Socket,
  target: { host: string; port: number },
  signal: AbortSignal,
  rejectUnauthorized: boolean,
): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const tls = tlsConnect({
      socket,
      // SNI carries host names only (RFC 6066).
      ...(isIP(target.host) ? {} : { servername: target.host }),
      rejectUnauthorized,
    })
    const onAbort = () => {
      tls.destroy()
      reject(new ProxyTestFailure("timeout"))
    }
    signal.addEventListener("abort", onAbort, { once: true })
    tls.once("secureConnect", () => {
      signal.removeEventListener("abort", onAbort)
      tls.end()
      tls.destroy()
      resolve()
    })
    tls.once("error", () => {
      signal.removeEventListener("abort", onAbort)
      reject(new ProxyTestFailure("zaloUnreachable"))
    })
  })

/**
 * Whether Zalo can be reached through the proxy: opens a `CONNECT` tunnel to
 * `id.zalo.me:443` and completes a verified TLS handshake with it, timed.
 * Never throws and never puts the URL in its answer. Does not vet the proxy
 * address: callers holding a user's URL check it first (the server must not
 * be made to probe its own network).
 */
export const testZaloProxy = async (
  value: string,
  options: {
    timeoutMs?: number
    /** Tests only: another target than Zalo. */
    target?: { host: string; port: number; rejectUnauthorized?: boolean }
  } = {},
): Promise<ZaloProxyTestResult> => {
  let proxyUrl: URL
  try {
    proxyUrl = parseZaloProxyUrl(value)
  } catch {
    return { ok: false, reason: "invalidUrl" }
  }
  const target = options.target ?? {
    host: ZALO_TEST_HOST,
    port: ZALO_TEST_PORT,
  }
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS,
  )
  const startedAt = performance.now()
  try {
    const socket = await openTunnel(proxyUrl, target, controller.signal)
    await handshake(
      socket,
      target,
      controller.signal,
      options.target?.rejectUnauthorized ?? true,
    )
    return { ok: true, latencyMs: Math.round(performance.now() - startedAt) }
  } catch (error) {
    if (error instanceof ProxyTestFailure) {
      return { ok: false, reason: error.reason }
    }
    return {
      ok: false,
      reason: controller.signal.aborted ? "timeout" : "unreachable",
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Finds a working proxy of the account's list, from the one in use onwards,
 * for the worker deciding whether repeated listener failures are the proxy's
 * fault and moving to the next one. `null` when it has none. The stored
 * addresses were vetted when they were saved.
 */
export const findWorkingZaloAccountProxy = async (
  auth: ZaloPersonalAuthValue,
): Promise<ZaloProxyFailover | null> => {
  const urls = await readZaloProxyUrls(auth)
  if (urls.length === 0) {
    return null
  }
  return await pickWorkingZaloProxy(
    urls,
    zaloActiveProxyIndex(auth, urls.length),
    (url) => testZaloProxy(url),
  )
}
