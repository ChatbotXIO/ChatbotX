import { type API, TikTok } from "tca-js"
import type { TiktokPersonalAuthValue } from "../schema"
import { toTiktokPersonalChannelError } from "./error-mapper"
import { buildTiktokProxyOptions, readTiktokProxyUrl } from "./proxy"
import { readTiktokPersonalSession } from "./session"

/**
 * How long one process reuses a logged-in session before logging in again.
 * Logging in costs two TikTok round-trips, so every send doing it would
 * double the traffic TikTok sees from the account; ten minutes keeps a
 * session that TikTok silently revoked from failing sends for long.
 */
const API_TTL_MS = 10 * 60 * 1000
const REQUEST_TIMEOUT_MS = 20_000

type CachedApi = { fingerprint: string; api: Promise<API>; expiresAt: number }

const apiCache = new Map<string, CachedApi>()

/**
 * Identifies the stored session and proxy: a new QR login re-encrypts with a
 * fresh IV, and a new proxy list (or a switch to another proxy of it)
 * changes the proxy part, so a cached login from the old cookies, or one
 * going out through the old proxy, is never reused.
 */
const sessionFingerprint = (auth: TiktokPersonalAuthValue): string =>
  [
    auth.session.iv,
    auth.session.tag,
    auth.proxy
      ? `${auth.proxy.iv}:${auth.proxy.tag}:${auth.proxyActive ?? 0}`
      : "direct",
  ].join(":")

/**
 * A tca-js client going out through `proxyUrl` (every HTTP call and the
 * message socket), or through the server's own address without one.
 */
export const createTiktokClient = (proxyUrl?: string | null): TikTok =>
  new TikTok({
    timeoutMs: REQUEST_TIMEOUT_MS,
    ...buildTiktokProxyOptions(proxyUrl),
  })

/**
 * Logs in with the stored session, through the account's own proxy when it
 * has one, without the per-process cache.
 */
export const loginWithSession = async (
  auth: TiktokPersonalAuthValue,
): Promise<API> => {
  const [session, proxyUrl] = await Promise.all([
    readTiktokPersonalSession(auth),
    readTiktokProxyUrl(auth),
  ])
  try {
    return await createTiktokClient(proxyUrl).login({
      cookies: session.cookies,
      userAgent: session.userAgent,
      ticketGuard: session.ticketGuard,
      ...(session.deviceId ? { deviceId: session.deviceId } : {}),
    })
  } catch (error) {
    throw toTiktokPersonalChannelError(error)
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
export const getTiktokApi = (auth: TiktokPersonalAuthValue): Promise<API> => {
  const now = Date.now()
  const fingerprint = sessionFingerprint(auth)
  const cached = apiCache.get(auth.tiktokUserId)
  if (cached && cached.fingerprint === fingerprint && cached.expiresAt > now) {
    return cached.api
  }
  sweepExpired(now)
  const entry: CachedApi = {
    fingerprint,
    api: loginWithSession(auth),
    expiresAt: now + API_TTL_MS,
  }
  apiCache.set(auth.tiktokUserId, entry)
  entry.api.catch(() => {
    if (apiCache.get(auth.tiktokUserId) === entry) {
      apiCache.delete(auth.tiktokUserId)
    }
  })
  return entry.api
}

/** Drops the cached login, e.g. after TikTok rejected a call with it. */
export const forgetTiktokApi = (tiktokUserId: string): void => {
  apiCache.delete(tiktokUserId)
}
