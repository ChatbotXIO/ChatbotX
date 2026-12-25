import {
  checkSsrfSafety,
  type SsrfCheckResult,
} from "@chatbotx.io/business/net/ssrf-guard"
import { encryptUtils } from "@chatbotx.io/encryption"
import { HttpsProxyAgent } from "https-proxy-agent"
import type { TikTokOptions } from "tca-js"
import { ProxyAgent, fetch as undiciFetch } from "undici"
import { z } from "zod"
import type { TiktokPersonalAuthValue } from "../schema"

/**
 * A channel's own forward proxies (ones that accept `CONNECT`), e.g.
 * `http://user:pass@203.0.113.7:3128`. Every TikTok call of the account (the
 * QR login's Chrome, the session login, API calls, media, the message
 * socket) goes through the one in use, so TikTok sees one address in the
 * account's own country instead of the server's: a login from a foreign
 * data centre is held for review and never completes. The URLs hold
 * passwords: they are stored encrypted, and no error, log or response ever
 * echoes them. No `node:` import here: this module is reached from the
 * builder's router graph (AGENTS.md invariant 25); the Node-only proxy test
 * lives in `proxy-check.ts`.
 */

/** The proxy as it may be shown: never the password. */
export type TiktokProxySummary = {
  host: string
  port: number
  hasAuth: boolean
}

/** What tca-js needs to send a client's HTTP and socket through a proxy. */
export type TiktokProxyClientOptions = Pick<TikTokOptions, "fetch" | "wsAgent">

/** What tca-js's QR login needs to start Chrome behind a proxy. */
export type TiktokQrLoginProxy = {
  server: string
  username?: string
  password?: string
  /** Chrome's `--host-resolver-rules`: pins an https proxy's name to its vetted address. */
  hostResolverRules?: string
  /** IANA time zone Chrome runs in: the proxy's, so the page sees no foreign clock. */
  timezone?: string
}

/**
 * A proxy URL whose address passed the SSRF check, with the address it
 * passed: every connection goes to `address`, never to a fresh lookup of
 * the name (DNS rebinding or split-horizon DNS could land on a private
 * address after the check). Built only by `vetTiktokProxyUrl`.
 */
export type VettedTiktokProxy = {
  /** The URL, credentials included: never log it. */
  url: string
  /** A public IP the proxy's name resolved to when it was checked. */
  address: string
}

/** The SSRF check (`checkSsrfSafety`); tests pass another one. */
export type TiktokProxyVet = (url: string) => Promise<SsrfCheckResult>

const PROXY_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:"])
const DEFAULT_PORTS: Readonly<Record<string, number>> = {
  "http:": 80,
  "https:": 443,
}

/** How many proxies one channel may list (the first working one is used). */
export const MAX_TIKTOK_PROXIES = 10

/** A proxy URL that is not `http(s)://host[:port]`; never carries the value. */
export class TiktokProxyUrlError extends Error {
  constructor() {
    super("The proxy must be an http:// or https:// URL with a host")
    this.name = "TiktokProxyUrlError"
  }
}

/**
 * Why a proxy's address was refused, for the logs: an IP that is private or
 * internal (`privateIp`), a name with no public address (`noPublicAddress`:
 * it does not exist or resolves to a private one; the SSRF check does not
 * tell them apart), DNS did not answer (`lookupFailed`), or the check itself
 * failed (`checkFailed`).
 */
export type TiktokProxyBlockedDetail =
  | "privateIp"
  | "noPublicAddress"
  | "lookupFailed"
  | "checkFailed"

/** A proxy whose address is private, internal or could not be resolved. */
export class TiktokProxyBlockedError extends Error {
  readonly detail: TiktokProxyBlockedDetail

  constructor(detail: TiktokProxyBlockedDetail = "privateIp") {
    super(
      "The proxy's address is not on the public internet or could not be resolved",
    )
    this.name = "TiktokProxyBlockedError"
    this.detail = detail
  }
}

/**
 * Host names (punycode for IDNs) and bracketed IPv6 literals only: a name
 * with other characters (`,` passes the URL parser) could smuggle a second
 * rule into Chrome's `--host-resolver-rules`.
 */
const PROXY_HOST_PATTERN = /^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])$/i

export const parseTiktokProxyUrl = (value: string): URL => {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new TiktokProxyUrlError()
  }
  const hasOnlyOrigin =
    (url.pathname === "/" || url.pathname === "") && !url.search && !url.hash
  if (
    !(
      PROXY_PROTOCOLS.has(url.protocol) &&
      PROXY_HOST_PATTERN.test(url.hostname) &&
      hasOnlyOrigin
    )
  ) {
    throw new TiktokProxyUrlError()
  }
  return url
}

export const tiktokProxyPort = (url: URL): number =>
  url.port ? Number(url.port) : (DEFAULT_PORTS[url.protocol] ?? 80)

const bareHost = (url: URL): string => url.hostname.replace(/^\[|\]$/g, "")

export const describeTiktokProxy = (value: string): TiktokProxySummary => {
  const url = parseTiktokProxyUrl(value)
  return {
    host: bareHost(url),
    port: tiktokProxyPort(url),
    hasAuth: Boolean(url.username || url.password),
  }
}

/** A proxy as it may be logged: `host:port`, or `invalid` for a bad URL. */
export const tiktokProxyLabel = (value: string): string => {
  try {
    const { host, port } = describeTiktokProxy(value)
    return `${host}:${port}`
  } catch {
    return "invalid"
  }
}

/**
 * Checks that the proxy's address is public and pins it: the URL with the
 * address it resolved to. Run it whenever a connection or client is built
 * from a stored URL, so a name that now resolves elsewhere is checked again.
 * Throws `TiktokProxyUrlError` (not a proxy URL) or `TiktokProxyBlockedError`
 * (private, internal, or the lookup failed); neither carries the URL.
 */
export const vetTiktokProxyUrl = async (
  value: string,
  vet: TiktokProxyVet = checkSsrfSafety,
): Promise<VettedTiktokProxy> => {
  const url = parseTiktokProxyUrl(value)
  let result: SsrfCheckResult
  try {
    result = await vet(url.href)
  } catch {
    throw new TiktokProxyBlockedError("checkFailed")
  }
  if (result.unsafe) {
    if (result.reason === "lookupFailed") {
      throw new TiktokProxyBlockedError("lookupFailed")
    }
    throw new TiktokProxyBlockedError(
      isIpHost(url.hostname) ? "privateIp" : "noPublicAddress",
    )
  }
  const address = result.resolvedIps[0]
  if (!address) {
    throw new TiktokProxyBlockedError("noPublicAddress")
  }
  return { url: url.href, address }
}

const IPV4_HOST = /^\d{1,3}(?:\.\d{1,3}){3}$/

/** `URL.hostname` is an IP literal (the parser normalises IPv4 forms). */
const isIpHost = (hostname: string): boolean =>
  IPV4_HOST.test(hostname) || hostname.startsWith("[")

/** An IP as a URL host: IPv6 bracketed. */
const ipAsHost = (address: string): string =>
  address.includes(":") ? `[${address}]` : address

/**
 * The name an https proxy's certificate is checked against (and sent as
 * SNI) once its connection goes to the pinned IP; `undefined` for an http
 * proxy or one given by IP.
 */
export const tiktokProxyServername = (
  proxy: VettedTiktokProxy,
): string | undefined => {
  const url = new URL(proxy.url)
  return url.protocol === "https:" && !isIpHost(url.hostname)
    ? url.hostname
    : undefined
}

/** The proxy URL with its host replaced by the pinned IP, credentials kept. */
const pinnedProxyUrl = (proxy: VettedTiktokProxy): URL => {
  const url = new URL(proxy.url)
  url.hostname = ipAsHost(proxy.address)
  return url
}

/**
 * Chrome's `--proxy-server` takes no credentials: they are answered over the
 * DevTools protocol by the patched tca-js (`patches/tca-js@0.5.0.patch`).
 * Chrome goes to the pinned address: an http proxy is named by it; an https
 * one keeps its name (its certificate is checked against it) and a
 * `--host-resolver-rules` entry maps the name to the address.
 */
export const toTiktokQrLoginProxy = (
  proxy: VettedTiktokProxy,
  timezone?: string | null,
): TiktokQrLoginProxy => {
  const url = new URL(proxy.url)
  const servername = tiktokProxyServername(proxy)
  return {
    server: servername
      ? `${url.protocol}//${url.host}`
      : `${url.protocol}//${ipAsHost(proxy.address)}:${tiktokProxyPort(url)}`,
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    ...(servername
      ? {
          hostResolverRules: `MAP ${servername} ${ipAsHost(proxy.address)}`,
        }
      : {}),
    ...(timezone ? { timezone } : {}),
  }
}

/**
 * Proxy clients are reused per URL and pinned address: each holds its own pool of connections
 * to the proxy. Bounded, oldest first out, so a long-running worker serving
 * many channels does not keep a client per proxy it ever saw.
 */
const MAX_CACHED_PROXIES = 500
const optionsCache = new Map<string, TiktokProxyClientOptions>()

/**
 * tca-js calls the injected `fetch` for every HTTP request (Node's own
 * `fetch` ignores an agent, so this one is undici's with a proxy
 * dispatcher) and opens the message socket with `wsAgent`. Both go through
 * the proxy, so TikTok sees one address for the login, the calls and the
 * socket.
 */
const createProxyOptions = (
  proxy: VettedTiktokProxy,
): TiktokProxyClientOptions => {
  // Both connect to the pinned IP; an https proxy's certificate is still
  // checked against its name.
  const pinned = pinnedProxyUrl(proxy)
  const servername = tiktokProxyServername(proxy)
  const dispatcher = new ProxyAgent({
    uri: pinned.href,
    ...(servername ? { proxyTls: { servername } } : {}),
  })
  const proxiedFetch = (input: unknown, init?: unknown) =>
    undiciFetch(
      input as Parameters<typeof undiciFetch>[0],
      {
        ...(init as Parameters<typeof undiciFetch>[1]),
        dispatcher,
      } as Parameters<typeof undiciFetch>[1],
    )
  return {
    fetch: proxiedFetch as unknown as typeof fetch,
    wsAgent: new HttpsProxyAgent(pinned, servername ? { servername } : {}),
  }
}

/**
 * The tca-js client options for one vetted proxy; empty without a proxy.
 * Keyed by the pinned address too: a name re-vetted to another address gets
 * new connections.
 */
export const buildTiktokProxyOptions = (
  proxy: VettedTiktokProxy | null | undefined,
): TiktokProxyClientOptions => {
  if (!proxy) {
    return {}
  }
  const key = `${proxy.address} ${proxy.url}`
  const cached = optionsCache.get(key)
  if (cached) {
    return cached
  }
  const options = createProxyOptions(proxy)
  optionsCache.set(key, options)
  if (optionsCache.size > MAX_CACHED_PROXIES) {
    const oldest = optionsCache.keys().next().value
    if (oldest !== undefined) {
      optionsCache.delete(oldest)
    }
  }
  return options
}

/**
 * Who an encrypted proxy list belongs to. An account binds it to its TikTok
 * uid. A QR login binds it to the login's id: the proxies are given before
 * the scan, so before anyone knows which account will sign in; the worker
 * re-encrypts them for the account once it does. A blob moved to another
 * row or login, or swapped with the session field, fails to decrypt.
 */
export type TiktokProxyOwner = { tiktokUserId: string } | { qrLoginId: string }

const proxyAad = (owner: TiktokProxyOwner): string =>
  "tiktokUserId" in owner
    ? `tiktokPersonal:proxy:${owner.tiktokUserId}`
    : `tiktokPersonal:qr-proxy:${owner.qrLoginId}`

const storedProxySchema = z.object({
  urls: z.array(z.string().min(1)).min(1).max(MAX_TIKTOK_PROXIES),
})

export type TiktokEncryptedProxies = NonNullable<
  TiktokPersonalAuthValue["proxy"]
>

/** Encrypts a proxy list (each URL validated first). */
export const encryptTiktokProxyUrls = async (
  owner: TiktokProxyOwner,
  values: readonly string[],
): Promise<TiktokEncryptedProxies> => {
  if (values.length === 0 || values.length > MAX_TIKTOK_PROXIES) {
    throw new TiktokProxyUrlError()
  }
  return await encryptUtils.encryptObject(
    { urls: values.map((value) => parseTiktokProxyUrl(value).href) },
    proxyAad(owner),
  )
}

/** Decrypts a stored proxy list, in order. */
export const decryptTiktokProxyUrls = async (
  owner: TiktokProxyOwner,
  blob: TiktokEncryptedProxies,
): Promise<string[]> => {
  const stored = await encryptUtils.decryptObject(
    blob,
    storedProxySchema,
    proxyAad(owner),
  )
  return stored.urls
}

/**
 * Which proxy of a list of `count` is in use: `auth.proxyActive`, or the
 * first when it is unset or past the end (the list got shorter).
 */
export const tiktokActiveProxyIndex = (
  auth: Pick<TiktokPersonalAuthValue, "proxyActive">,
  count: number,
): number => {
  const active = auth.proxyActive ?? 0
  return active < count ? active : 0
}

/** Which proxy of a channel's list works, from the one in use onwards. */
export type TiktokProxyFailover =
  /** The proxy in use answers. */
  | { status: "ok"; index: number }
  /** It does not, but this one (later in the list, wrapping round) does. */
  | { status: "switched"; index: number }
  /** None of them answers. */
  | { status: "allDead" }

/**
 * Tests the proxy in use, then each next one in order (wrapping round), one
 * at a time, and stops at the first that answers. The test is passed in
 * (`testTiktokProxy`, which vets each address first, lives in the Node-only
 * `proxy-check.ts`); this module stays free of Node-only imports.
 */
export const pickWorkingTiktokProxy = async (
  urls: readonly string[],
  active: number,
  test: (url: string, index: number) => Promise<{ ok: boolean }>,
): Promise<TiktokProxyFailover> => {
  for (let step = 0; step < urls.length; step += 1) {
    const index = (active + step) % urls.length
    const url = urls[index]
    if (url && (await test(url, index)).ok) {
      return step === 0
        ? { status: "ok", index }
        : { status: "switched", index }
    }
  }
  return { status: "allDead" }
}

/** The account's whole proxy list, decrypted; empty when it has none. */
export const readTiktokProxyUrls = async (
  auth: Pick<TiktokPersonalAuthValue, "tiktokUserId" | "proxy">,
): Promise<string[]> =>
  auth.proxy
    ? await decryptTiktokProxyUrls(
        { tiktokUserId: auth.tiktokUserId },
        auth.proxy,
      )
    : []

/**
 * The proxy the account goes out through now (`auth.proxyActive` of its
 * list), decrypted; `null` when it has none. Every call of the account uses
 * this one, so TikTok sees a single address.
 */
export const readTiktokProxyUrl = async (
  auth: Pick<TiktokPersonalAuthValue, "tiktokUserId" | "proxy" | "proxyActive">,
): Promise<string | null> => {
  const urls = await readTiktokProxyUrls(auth)
  return urls[tiktokActiveProxyIndex(auth, urls.length)] ?? null
}
