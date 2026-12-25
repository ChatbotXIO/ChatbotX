import { request as httpRequest } from "node:http"
import { request as httpsRequest } from "node:https"
import { isIP, type Socket } from "node:net"
import { connect as tlsConnect } from "node:tls"
import type { TiktokPersonalAuthValue } from "../schema"
import {
  buildTiktokProxyOptions,
  pickWorkingTiktokProxy,
  readTiktokProxyUrls,
  TiktokProxyBlockedError,
  type TiktokProxyVet,
  tiktokActiveProxyIndex,
  tiktokProxyPort,
  tiktokProxyServername,
  type VettedTiktokProxy,
  vetTiktokProxyUrl,
} from "./proxy"

/**
 * Node-only (raw `CONNECT` and TLS): exported through the package's
 * `./proxy-check` subpath, never from its index, which the builder's router
 * graph reaches (AGENTS.md invariant 25).
 */

/** Why a proxy test failed. */
export type TiktokProxyTestFailure =
  /** Not an `http(s)://host:port` URL. */
  | "invalidUrl"
  /** The proxy's address is private or internal, or its name did not resolve. */
  | "blocked"
  /** Nothing answers at the proxy's address. */
  | "unreachable"
  /** The proxy asked for a user name and password, or refused them (407). */
  | "authFailed"
  /** The proxy answered but would not open a tunnel to TikTok. */
  | "rejected"
  /** The tunnel opened but TikTok did not answer through it. */
  | "tiktokUnreachable"
  | "timeout"

export type TiktokProxyTestResult =
  | { ok: true; latencyMs: number }
  | { ok: false; reason: TiktokProxyTestFailure }

const TIKTOK_TEST_HOST = "www.tiktok.com"
const TIKTOK_TEST_PORT = 443
const DEFAULT_TEST_TIMEOUT_MS = 10_000

class ProxyTestFailure extends Error {
  readonly reason: TiktokProxyTestFailure
  constructor(reason: TiktokProxyTestFailure) {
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

/**
 * Asks the proxy, at its pinned address, for a tunnel to `target`; resolves
 * with the open socket. An https proxy's certificate is checked against its
 * name (`servername`), or against the IP it was given by (`""`: no SNI).
 */
const openTunnel = (
  proxy: VettedTiktokProxy,
  target: { host: string; port: number },
  signal: AbortSignal,
): Promise<Socket> =>
  new Promise<Socket>((resolve, reject) => {
    const proxyUrl = new URL(proxy.url)
    const isHttps = proxyUrl.protocol === "https:"
    const request = (isHttps ? httpsRequest : httpRequest)({
      host: proxy.address,
      port: tiktokProxyPort(proxyUrl),
      ...(isHttps ? { servername: tiktokProxyServername(proxy) ?? "" } : {}),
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

/** A verified TLS handshake with the target over the tunnel: TikTok answered. */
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
      reject(new ProxyTestFailure("tiktokUnreachable"))
    })
  })

type TiktokProxyTestOptions = {
  timeoutMs?: number
  /** Tests only: another target than TikTok. */
  target?: { host: string; port: number; rejectUnauthorized?: boolean }
  /** Tests only: another SSRF check than `checkSsrfSafety`. */
  vet?: TiktokProxyVet
}

/** The test itself, through a proxy already vetted and pinned. */
const testVettedTiktokProxy = async (
  proxy: VettedTiktokProxy,
  options: TiktokProxyTestOptions,
): Promise<TiktokProxyTestResult> => {
  const target = options.target ?? {
    host: TIKTOK_TEST_HOST,
    port: TIKTOK_TEST_PORT,
  }
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS,
  )
  const startedAt = performance.now()
  try {
    const socket = await openTunnel(proxy, target, controller.signal)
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

/** Vets the proxy's address (`vetTiktokProxyUrl`); a failure as a test result. */
const vetForTest = async (
  value: string,
  vet: TiktokProxyVet | undefined,
): Promise<
  | { ok: true; proxy: VettedTiktokProxy }
  | { ok: false; reason: TiktokProxyTestFailure }
> => {
  try {
    return { ok: true, proxy: await vetTiktokProxyUrl(value, vet) }
  } catch (error) {
    return {
      ok: false,
      reason:
        error instanceof TiktokProxyBlockedError ? "blocked" : "invalidUrl",
    }
  }
}

/**
 * Whether TikTok can be reached through the proxy: checks that its address
 * is public (a private, loopback or cloud metadata one is `blocked` before
 * any socket opens, or the test would let a caller probe the server's
 * network), then opens a `CONNECT` tunnel to `www.tiktok.com:443` at the
 * address that check passed and completes a verified TLS handshake with
 * TikTok, timed. Never throws and never puts the URL in its answer.
 */
export const testTiktokProxy = async (
  value: string,
  options: TiktokProxyTestOptions = {},
): Promise<TiktokProxyTestResult> => {
  const vetted = await vetForTest(value, options.vet)
  if (!vetted.ok) {
    return vetted
  }
  return await testVettedTiktokProxy(vetted.proxy, options)
}

/** A working proxy of a list, vetted and pinned, ready to connect through. */
export type TiktokWorkingProxy =
  | { status: "ok" | "switched"; index: number; proxy: VettedTiktokProxy }
  | { status: "allDead" }

/**
 * Finds a working proxy of `urls`, from `active` onwards (wrapping round),
 * vetting each stored address again before testing it, and hands back the
 * one that worked pinned to the address it was tested at: whoever connects
 * through it next goes to that address, not to a new lookup.
 */
export const findWorkingTiktokProxy = async (
  urls: readonly string[],
  active: number,
  options: TiktokProxyTestOptions = {},
): Promise<TiktokWorkingProxy> => {
  // Set by the test below; read once the walk ends.
  let working = null as VettedTiktokProxy | null
  const found = await pickWorkingTiktokProxy(urls, active, async (url) => {
    const vetted = await vetForTest(url, options.vet)
    if (!vetted.ok) {
      return vetted
    }
    const result = await testVettedTiktokProxy(vetted.proxy, options)
    if (result.ok) {
      working = vetted.proxy
    }
    return result
  })
  if (found.status === "allDead" || !working) {
    return { status: "allDead" }
  }
  return { ...found, proxy: working }
}

/**
 * Finds a working proxy of the account's list, from the one in use onwards,
 * for the worker deciding whether repeated listener failures are the proxy's
 * fault and moving to the next one. `null` when it has none. Each stored
 * address is vetted again: the name may resolve elsewhere now.
 */
export const findWorkingTiktokAccountProxy = async (
  auth: TiktokPersonalAuthValue,
  options: TiktokProxyTestOptions = {},
): Promise<TiktokWorkingProxy | null> => {
  const urls = await readTiktokProxyUrls(auth)
  if (urls.length === 0) {
    return null
  }
  return await findWorkingTiktokProxy(
    urls,
    tiktokActiveProxyIndex(auth, urls.length),
    options,
  )
}

const PROXY_GEO_URL = "https://ipinfo.io/json"
const PROXY_GEO_TIMEOUT_MS = 5000

/** A time zone this runtime knows (`Asia/Ho_Chi_Minh`), never free text. */
const isKnownTimezone = (value: unknown): value is string => {
  if (typeof value !== "string" || value.length > 64) {
    return false
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value })
    return true
  } catch {
    return false
  }
}

/** Where the proxy's exit address is, as ipinfo.io places it. */
export type TiktokProxyGeo = {
  ip: string | null
  country: string | null
  region: string | null
  city: string | null
  /** The network that owns the address (`AS45899 VNPT Corp`). */
  org: string | null
  timezone: string | null
}

/** A short plain-text field of the geo answer, never free-form junk. */
const geoText = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= 128
    ? value
    : null

/**
 * Where the proxy's exit address is, asked through the proxy itself
 * (ipinfo.io sees only the proxy's address). `null` when the lookup fails;
 * never throws.
 */
export const lookupTiktokProxyGeo = async (
  proxy: VettedTiktokProxy,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<TiktokProxyGeo | null> => {
  const proxiedFetch = options.fetch ?? buildTiktokProxyOptions(proxy).fetch
  if (!proxiedFetch) {
    return null
  }
  try {
    const response = await proxiedFetch(PROXY_GEO_URL, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(options.timeoutMs ?? PROXY_GEO_TIMEOUT_MS),
    })
    if (!response.ok) {
      return null
    }
    const body = (await response.json()) as Record<string, unknown>
    return {
      ip: geoText(body.ip),
      country: geoText(body.country),
      region: geoText(body.region),
      city: geoText(body.city),
      org: geoText(body.org),
      timezone: isKnownTimezone(body.timezone) ? body.timezone : null,
    }
  } catch {
    return null
  }
}

/**
 * The time zone of the proxy's exit address. The QR login's Chrome runs in
 * it: a page whose clock says the server's country, behind a proxy in
 * another, is a login TikTok places in the server's country. `null` when the
 * lookup fails; never throws.
 */
export const lookupTiktokProxyTimezone = async (
  proxy: VettedTiktokProxy,
  options: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<string | null> =>
  (await lookupTiktokProxyGeo(proxy, options))?.timezone ?? null
