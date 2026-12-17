import { type API, type Credentials, Zalo } from "zca-js"
import type { ZaloPersonalAuthValue } from "../schema"
import { toZaloPersonalLoginError } from "./error-mapper"
import { buildZaloProxyOptions, readZaloProxyUrl } from "./proxy"
import { readZaloPersonalSession } from "./session"

/**
 * How long one process reuses a logged-in session before logging in again.
 * Logging in costs two Zalo round-trips, so every send doing it would double
 * the traffic Zalo sees from the account; ten minutes keeps a session that
 * Zalo silently revoked from failing sends for long.
 */
const API_TTL_MS = 10 * 60 * 1000

type CachedApi = { fingerprint: string; api: Promise<API>; expiresAt: number }

const apiCache = new Map<string, CachedApi>()

/**
 * Identifies the stored session and proxy: a new QR login or a new proxy
 * re-encrypts with a fresh IV, so a cached login from the old cookies, or
 * one going out through the old proxy, is never reused.
 */
const sessionFingerprint = (auth: ZaloPersonalAuthValue): string =>
  [
    auth.session.iv,
    auth.session.tag,
    auth.proxy
      ? `${auth.proxy.iv}:${auth.proxy.tag}:${auth.proxyActive ?? 0}`
      : "direct",
  ].join(":")

/**
 * `zca-js` client options. `checkUpdate` would call npm on every login and
 * `logging` writes to `console`; neither belongs in a server. With a proxy
 * URL, the client (its login, API calls and listener socket) goes through
 * that proxy; without one, out of the server's own address.
 */
export const createZaloClient = (proxyUrl?: string | null): Zalo =>
  new Zalo({
    selfListen: true,
    checkUpdate: false,
    logging: false,
    ...buildZaloProxyOptions(proxyUrl),
  })

/**
 * Logs in with the stored session, through the account's own proxy when it
 * has one, without the per-process cache.
 */
export const loginWithSession = async (
  auth: ZaloPersonalAuthValue,
): Promise<API> => {
  const [session, proxyUrl] = await Promise.all([
    readZaloPersonalSession(auth),
    readZaloProxyUrl(auth),
  ])
  try {
    return await createZaloClient(proxyUrl).login({
      cookie: session.cookie as Credentials["cookie"],
      imei: session.imei,
      userAgent: session.userAgent,
      language: session.language ?? "vi",
    })
  } catch (error) {
    throw toZaloPersonalLoginError(error)
  }
}

const sweepExpired = (now: number): void => {
  for (const [key, entry] of apiCache) {
    if (entry.expiresAt <= now) {
      apiCache.delete(key)
    }
  }
}

/**
 * A logged-in API for the account, shared by every caller in this process:
 * concurrent sends wait on one login instead of each starting their own.
 * A failed login is never cached.
 */
export const getZaloApi = (auth: ZaloPersonalAuthValue): Promise<API> => {
  const now = Date.now()
  const fingerprint = sessionFingerprint(auth)
  const cached = apiCache.get(auth.zaloUserId)
  if (cached && cached.fingerprint === fingerprint && cached.expiresAt > now) {
    return cached.api
  }
  sweepExpired(now)
  const entry: CachedApi = {
    fingerprint,
    api: loginWithSession(auth),
    expiresAt: now + API_TTL_MS,
  }
  apiCache.set(auth.zaloUserId, entry)
  entry.api.catch(() => {
    if (apiCache.get(auth.zaloUserId) === entry) {
      apiCache.delete(auth.zaloUserId)
    }
  })
  return entry.api
}

/** Drops the cached login, e.g. after Zalo rejected a call with it. */
export const forgetZaloApi = (zaloUserId: string): void => {
  apiCache.delete(zaloUserId)
}
