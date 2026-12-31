import { pinnedGet, withAddressFallback } from "./pinned-fetch"
import { checkSsrfSafety, isBlockedIp } from "./ssrf-guard"

/**
 * Node-only (undici, through `pinned-fetch`). Not re-exported from the package
 * index: import the `@chatbotx.io/utils/net/guarded-get` subpath in server-only
 * code (AGENTS.md invariant 25). The one redirect-following, vetted GET the
 * feed fetchers and the media downloads share; each caller maps the failures
 * to its own error type.
 */

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
])

/** Why a guarded GET stopped before it had a final answer. */
export type GuardedGetFailure =
  /** The address is not a web address. */
  | "notWeb"
  /** The address resolves somewhere that is not allowed. */
  | "blocked"
  | "timeout"
  | "unreachable"
  /** A redirect without a usable `Location`. */
  | "noLocation"
  | "tooManyRedirects"

/** The media type of a `Content-Type` header, lower case, without parameters. */
export const baseContentType = (value: string | null): string =>
  (value ?? "").split(";")[0]?.trim().toLowerCase() ?? ""

/** Reads at most `maxBytes`; a longer body aborts the read and throws `onTooLarge()`. */
export const readCapped = async (
  response: Response,
  maxBytes: number,
  onTooLarge: () => Error,
): Promise<Buffer> => {
  const reader = response.body?.getReader()
  if (!reader) {
    return Buffer.alloc(0)
  }
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw onTooLarge()
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

const hasWebProtocol = (url: URL): boolean =>
  url.protocol === "https:" || url.protocol === "http:"

export type GuardedGetFail = (
  failure: GuardedGetFailure,
  cause?: unknown,
) => Error

type HopRequest = {
  fail: GuardedGetFail
  headers: Record<string, string>
  reuseAddresses: boolean
  signal: AbortSignal
  url: string
}

const failRequest = ({ fail, signal }: HopRequest, cause: unknown): Error =>
  fail(signal.aborted ? "timeout" : "unreachable", cause)

/** One hop to a host the caller trusts: no address check, and no redirect followed. */
const getTrusted = async (request: HopRequest): Promise<Response> => {
  try {
    return await fetch(request.url, {
      headers: request.headers,
      redirect: "manual",
      signal: request.signal,
    })
  } catch (error) {
    throw failRequest(request, error)
  }
}

type HostResolver = (hostname: string) => Promise<string[]>

let backupResolver: HostResolver | null = null

/**
 * The server's own DNS, used when the public DNS service cannot answer, so an
 * outage of that service does not lose files. A Node process registers it at
 * startup: `node:dns` cannot be imported here (AGENTS.md invariant 25).
 */
export const registerBackupResolver = (resolver: HostResolver | null): void => {
  backupResolver = resolver
}

/** The host's addresses from the backup resolver; none when it cannot answer. */
const resolveWithBackup = async (request: HopRequest): Promise<string[]> => {
  let addresses: string[]
  try {
    addresses = (await backupResolver?.(new URL(request.url).hostname)) ?? []
  } catch {
    return []
  }
  if (addresses.some(isBlockedIp)) {
    throw request.fail("blocked")
  }
  return addresses
}

const VETTED_HOST_TTL_MS = 60 * 1000
const MAX_VETTED_HOSTS = 1000
/**
 * Vetted addresses per host. A broadcast downloads one file for every contact,
 * and the check asks a public DNS service twice each time. Reuse is safe: the
 * socket is pinned to these addresses, whatever the host resolves to by then.
 */
const vettedHosts = new Map<string, { addresses: string[]; until: number }>()

/** The addresses of the host that may be requested. */
const vetAddresses = async (request: HopRequest): Promise<string[]> => {
  const { host } = new URL(request.url)
  const known = request.reuseAddresses ? vettedHosts.get(host) : undefined
  if (known && known.until > Date.now()) {
    return known.addresses
  }
  const verdict = await checkSsrfSafety(request.url)
  if (verdict.unsafe && verdict.reason !== "lookupFailed") {
    throw request.fail("blocked")
  }
  const addresses = verdict.unsafe
    ? await resolveWithBackup(request)
    : verdict.resolvedIps
  if (addresses.length === 0) {
    // A failed lookup says nothing about the address, so it can be retried.
    throw request.fail(
      "unreachable",
      new Error("DNS lookup failed for the requested host"),
    )
  }
  if (!request.reuseAddresses) {
    return addresses
  }
  if (vettedHosts.size >= MAX_VETTED_HOSTS) {
    vettedHosts.clear()
  }
  vettedHosts.set(host, {
    addresses,
    until: Date.now() + VETTED_HOST_TTL_MS,
  })
  return addresses
}

/** One hop on a socket pinned to a vetted address of the host. */
const getPinned = async (request: HopRequest): Promise<Response> => {
  const addresses = await vetAddresses(request)
  try {
    return await withAddressFallback(addresses, request.signal, (candidate) =>
      pinnedGet({
        address: candidate,
        headers: request.headers,
        signal: request.signal,
        url: request.url,
      }),
    )
  } catch (error) {
    // The host may have moved: the next request asks for its addresses again.
    vettedHosts.delete(new URL(request.url).host)
    throw failRequest(request, error)
  }
}

/**
 * GETs `start`, following at most `maxRedirects` redirects. Every hop is vetted
 * and requested as one step on a socket pinned to a vetted address, unless
 * `isTrusted` accepts the hop: a trusted hop is requested directly (a redirect
 * from it is still followed one checked hop at a time). Returns the first
 * answer that is not a redirect; the caller reads the body (and must cancel it).
 */
export const guardedGet = async (input: {
  fail: GuardedGetFail
  /** A function is evaluated for every hop, so a credential stays on its own host. */
  headers: Record<string, string> | ((url: string) => Record<string, string>)
  /** Evaluated for every hop. */
  isTrusted?: (url: string) => boolean
  maxRedirects: number
  /** Reuses a host's checked addresses for a minute: for a file sent to many contacts. */
  reuseAddresses?: boolean
  signal: AbortSignal
  start: string
}): Promise<{ finalUrl: string; response: Response }> => {
  const { fail, signal } = input
  let current = input.start
  for (let hop = 0; hop <= input.maxRedirects; hop++) {
    let url: URL
    try {
      url = new URL(current)
    } catch {
      throw fail("notWeb")
    }
    const isTrusted = input.isTrusted?.(current) ?? false
    if (!(isTrusted || hasWebProtocol(url))) {
      throw fail("notWeb")
    }
    const request: HopRequest = {
      fail,
      headers:
        typeof input.headers === "function"
          ? input.headers(current)
          : input.headers,
      reuseAddresses: input.reuseAddresses ?? false,
      signal,
      url: current,
    }
    const response = isTrusted
      ? await getTrusted(request)
      : await getPinned(request)
    if (!REDIRECT_STATUSES.has(response.status)) {
      return { finalUrl: current, response }
    }
    await response.body?.cancel().catch(() => undefined)
    const location = response.headers.get("location")
    try {
      if (!location) {
        throw new Error("no location")
      }
      current = new URL(location, current).toString()
    } catch {
      throw fail("noLocation")
    }
  }
  throw fail("tooManyRedirects")
}

/**
 * Runs `attempt` over https first when `url` is http, and over http only when
 * that fails for a reason http could change (not a size or a policy refusal,
 * which would only download the same thing twice).
 */
export const withHttpsUpgrade = async <T>(
  url: string,
  attempt: (url: string) => Promise<T>,
  canRetryOverHttp: (error: unknown) => boolean,
): Promise<T> => {
  if (!url.startsWith("http:")) {
    return await attempt(url)
  }
  try {
    return await attempt(`https:${url.slice("http:".length)}`)
  } catch (error) {
    if (!canRetryOverHttp(error)) {
      throw error
    }
    return await attempt(url)
  }
}
