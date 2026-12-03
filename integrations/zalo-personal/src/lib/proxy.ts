import { HttpsProxyAgent } from "https-proxy-agent"
import { ProxyAgent, fetch as undiciFetch } from "undici"
import type { Zalo } from "zca-js"

/**
 * A forward proxy (one that accepts `CONNECT`) every Zalo request goes
 * through, e.g. `http://user:pass@203.0.113.7:3128`. Zalo refuses a Zalo Web
 * QR login confirmed from an address it does not trust (a data-centre IP
 * abroad), so a server outside Vietnam sends through a Vietnamese one. Unset:
 * the server's own address.
 */
export const ZALO_PERSONAL_PROXY_URL_ENV = "ZALO_PERSONAL_PROXY_URL"

type ZaloClientOptions = NonNullable<ConstructorParameters<typeof Zalo>[0]>

type ZaloProxyOptions = Pick<ZaloClientOptions, "agent" | "polyfill">

let cached: { url: string; options: ZaloProxyOptions } | null = null

const readProxyUrl = (): string | null =>
  process.env[ZALO_PERSONAL_PROXY_URL_ENV]?.trim() || null

const PROXY_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:"])

const parseProxyUrl = (value: string): URL => {
  // The value may hold a password: the error never echoes it.
  const invalid = new Error(
    `${ZALO_PERSONAL_PROXY_URL_ENV} must be an http:// or https:// proxy URL`,
  )
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw invalid
  }
  if (!(PROXY_PROTOCOLS.has(url.protocol) && url.hostname)) {
    throw invalid
  }
  return url
}

/**
 * zca-js sends HTTP through `polyfill` (Node's own `fetch` ignores an
 * `agent`, so this one routes undici's `fetch` through the proxy) and opens
 * the listener socket with `agent`. Both go through the proxy, so Zalo sees
 * one address for the login, the API calls and the socket.
 */
const buildProxyOptions = (url: string): ZaloProxyOptions => {
  const proxyUrl = parseProxyUrl(url)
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

/** The proxy options for a new zca-js client; empty when no proxy is set. */
export const resolveZaloProxyOptions = (): ZaloProxyOptions => {
  const url = readProxyUrl()
  if (!url) {
    return {}
  }
  if (cached?.url !== url) {
    cached = { url, options: buildProxyOptions(url) }
  }
  return cached.options
}
