import { encryptUtils } from "@chatbotx.io/encryption"
import { HttpsProxyAgent } from "https-proxy-agent"
import { ProxyAgent, fetch as undiciFetch } from "undici"
import type { Zalo } from "zca-js"
import { z } from "zod"
import type { ZaloPersonalAuthValue } from "../schema"

/**
 * A channel's own forward proxy (one that accepts `CONNECT`), e.g.
 * `http://user:pass@203.0.113.7:3128`. Every Zalo call of the account (QR
 * login, session login, API calls, the listener socket, old message sync)
 * goes through it, so Zalo sees the proxy's address instead of the server's.
 * The URL holds a password: it is stored encrypted in `auth.proxy`, and no
 * error, log or response ever echoes it. No `node:` import here: this module
 * is reached from the builder's router graph (AGENTS.md invariant 25); the
 * Node-only proxy test lives in `proxy-check.ts`.
 */

type ZaloClientOptions = NonNullable<ConstructorParameters<typeof Zalo>[0]>

export type ZaloProxyOptions = Pick<ZaloClientOptions, "agent" | "polyfill">

/** The proxy as it may be shown: never the password. */
export type ZaloProxySummary = {
  host: string
  port: number
  hasAuth: boolean
}

const PROXY_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:"])
const DEFAULT_PORTS: Readonly<Record<string, number>> = {
  "http:": 80,
  "https:": 443,
}

/** A proxy URL that is not `http(s)://host[:port]`; never carries the value. */
export class ZaloProxyUrlError extends Error {
  constructor() {
    super("The proxy must be an http:// or https:// URL with a host")
    this.name = "ZaloProxyUrlError"
  }
}

export const parseZaloProxyUrl = (value: string): URL => {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new ZaloProxyUrlError()
  }
  const hasOnlyOrigin =
    (url.pathname === "/" || url.pathname === "") && !url.search && !url.hash
  if (!(PROXY_PROTOCOLS.has(url.protocol) && url.hostname && hasOnlyOrigin)) {
    throw new ZaloProxyUrlError()
  }
  return url
}

export const zaloProxyPort = (url: URL): number =>
  url.port ? Number(url.port) : (DEFAULT_PORTS[url.protocol] ?? 80)

export const describeZaloProxy = (value: string): ZaloProxySummary => {
  const url = parseZaloProxyUrl(value)
  return {
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: zaloProxyPort(url),
    hasAuth: Boolean(url.username || url.password),
  }
}

/**
 * Proxy clients are reused per URL: each holds its own pool of connections
 * to the proxy. Bounded, oldest first out, so a long-running worker serving
 * many channels does not keep a client per proxy it ever saw.
 */
const MAX_CACHED_PROXIES = 500
const optionsCache = new Map<string, ZaloProxyOptions>()

/**
 * zca-js sends HTTP through `polyfill` (Node's own `fetch` ignores an
 * `agent`, so this one routes undici's `fetch` through the proxy) and opens
 * the listener socket with `agent`. Both go through the proxy, so Zalo sees
 * one address for the login, the API calls and the socket.
 */
const createProxyOptions = (proxyUrl: URL): ZaloProxyOptions => {
  const dispatcher = new ProxyAgent(proxyUrl.href)
  const proxiedFetch = (input: unknown, init?: unknown) =>
    undiciFetch(
      input as Parameters<typeof undiciFetch>[0],
      {
        ...(init as Parameters<typeof undiciFetch>[1]),
        dispatcher,
      } as Parameters<typeof undiciFetch>[1],
    )
  return {
    agent: new HttpsProxyAgent(proxyUrl),
    polyfill: proxiedFetch as unknown as typeof fetch,
  }
}

/** The zca-js client options for one proxy URL; empty without a proxy. */
export const buildZaloProxyOptions = (
  value: string | null | undefined,
): ZaloProxyOptions => {
  if (!value) {
    return {}
  }
  const proxyUrl = parseZaloProxyUrl(value)
  const key = proxyUrl.href
  const cached = optionsCache.get(key)
  if (cached) {
    return cached
  }
  const options = createProxyOptions(proxyUrl)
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
 * The AES-GCM additional data binding a proxy blob to one Zalo account, and
 * apart from the session's: a blob moved to another row, or swapped with the
 * session field, fails to decrypt.
 */
const proxyAad = (zaloUserId: string): string =>
  `zaloPersonal:proxy:${zaloUserId}`

/** How many proxies one channel may list (the first working one is used). */
export const MAX_ZALO_PROXIES = 10

/**
 * A blob holds the channel's proxy list in order. Channels saved before
 * lists existed hold one `url`: read as a list of one.
 */
const storedProxySchema = z.union([
  z.object({ urls: z.array(z.string().min(1)).min(1) }),
  z.object({ url: z.string().min(1) }),
])

/** Encrypts a proxy list (each URL validated first) for `auth.proxy`. */
export const encryptZaloProxyUrls = async (
  zaloUserId: string,
  values: readonly string[],
): Promise<NonNullable<ZaloPersonalAuthValue["proxy"]>> => {
  if (values.length === 0 || values.length > MAX_ZALO_PROXIES) {
    throw new ZaloProxyUrlError()
  }
  return await encryptUtils.encryptObject(
    { urls: values.map((value) => parseZaloProxyUrl(value).href) },
    proxyAad(zaloUserId),
  )
}

/** Decrypts a stored proxy blob of the account `zaloUserId`, in order. */
export const decryptZaloProxyUrls = async (
  zaloUserId: string,
  blob: NonNullable<ZaloPersonalAuthValue["proxy"]>,
): Promise<string[]> => {
  const stored = await encryptUtils.decryptObject(
    blob,
    storedProxySchema,
    proxyAad(zaloUserId),
  )
  return "urls" in stored ? stored.urls : [stored.url]
}

/**
 * Which proxy of a list of `count` is in use: `auth.proxyActive`, or the
 * first when it is unset or past the end (the list got shorter).
 */
export const zaloActiveProxyIndex = (
  auth: Pick<ZaloPersonalAuthValue, "proxyActive">,
  count: number,
): number => {
  const active = auth.proxyActive ?? 0
  return active < count ? active : 0
}

/** Which proxy of a channel's list works, from the one in use onwards. */
export type ZaloProxyFailover =
  /** The proxy in use answers. */
  | { status: "ok"; index: number }
  /** It does not, but this one (later in the list, wrapping round) does. */
  | { status: "switched"; index: number }
  /** None of them answers. */
  | { status: "allDead" }

/**
 * Tests the proxy in use, then each next one in order (wrapping round), one
 * at a time, and stops at the first that answers. The test is passed in: the
 * worker uses the raw one, the builder its SSRF-guarded one; this module
 * stays free of Node-only imports.
 */
export const pickWorkingZaloProxy = async (
  urls: readonly string[],
  active: number,
  test: (url: string) => Promise<{ ok: boolean }>,
): Promise<ZaloProxyFailover> => {
  for (let step = 0; step < urls.length; step += 1) {
    const index = (active + step) % urls.length
    const url = urls[index]
    if (url && (await test(url)).ok) {
      return step === 0
        ? { status: "ok", index }
        : { status: "switched", index }
    }
  }
  return { status: "allDead" }
}

/** The account's whole proxy list, decrypted; empty when it has none. */
export const readZaloProxyUrls = async (
  auth: Pick<ZaloPersonalAuthValue, "zaloUserId" | "proxy">,
): Promise<string[]> =>
  auth.proxy ? await decryptZaloProxyUrls(auth.zaloUserId, auth.proxy) : []

/**
 * The proxy the account goes out through now (`auth.proxyActive` of its
 * list), decrypted; `null` when it has none. Every call of the account uses
 * this one, so Zalo sees a single address.
 */
export const readZaloProxyUrl = async (
  auth: Pick<ZaloPersonalAuthValue, "zaloUserId" | "proxy" | "proxyActive">,
): Promise<string | null> => {
  const urls = await readZaloProxyUrls(auth)
  return urls[zaloActiveProxyIndex(auth, urls.length)] ?? null
}
