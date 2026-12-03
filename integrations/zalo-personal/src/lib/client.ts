import { type API, type Credentials, Zalo } from "zca-js"
import type { ZaloPersonalAuthValue } from "../schema"
import { toZaloPersonalLoginError } from "./error-mapper"
import { resolveZaloProxyOptions } from "./proxy"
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
 * Identifies the stored session: a new QR login re-encrypts the session with
 * a fresh IV, so a cached login from the old cookies is never reused.
 */
const sessionFingerprint = (auth: ZaloPersonalAuthValue): string =>
  `${auth.session.iv}:${auth.session.tag}`

/**
 * `zca-js` client options. `checkUpdate` would call npm on every login and
 * `logging` writes to `console`; neither belongs in a server. Every client
 * (QR login, stored-session login, its API calls and listener socket) goes
 * through `ZALO_PERSONAL_PROXY_URL` when it is set.
 */
export const createZaloClient = (): Zalo =>
  new Zalo({
    selfListen: true,
    checkUpdate: false,
    logging: false,
    ...resolveZaloProxyOptions(),
  })

/** Logs in with the stored session, without the per-process cache. */
export const loginWithSession = async (
  auth: ZaloPersonalAuthValue,
): Promise<API> => {
  const session = await readZaloPersonalSession(auth)
  try {
    return await createZaloClient().login({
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
