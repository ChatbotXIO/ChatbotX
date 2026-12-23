import { type API, loginQR, TikTokError } from "tca-js"
import { createTiktokClient } from "../lib/client"
import { logger } from "../lib/logger"
import { toTiktokQrLoginProxy } from "../lib/proxy"
import type { TiktokPersonalSession } from "../schema"
import { tiktokTicketGuardSchema } from "../schema"

/** Upper bound for one whole login: scan, confirm on the phone, log in. */
export const TIKTOK_QR_LOGIN_DEADLINE_MS = 3 * 60 * 1000
/** A TikTok QR lives about a minute; the page renews it this many times. */
const QR_MAX_REFRESH = 2
/** Assumed lifetime of a QR when TikTok does not say. */
export const TIKTOK_QR_LIFETIME_MS = 60_000

export type TiktokQrLoginEvent =
  | { type: "qr"; image: string; expiresAt: number }
  | { type: "scanned" }

export type TiktokQrLoginFailure =
  | "expired"
  | "cancelled"
  | "failed"
  /** No Chrome / Chromium on the worker: QR login cannot run there. */
  | "browserMissing"
  /** Logged in, but TikTok did not hand over the keys it signs sends with. */
  | "ticketGuardMissing"

export class TiktokQrLoginError extends Error {
  readonly reason: TiktokQrLoginFailure

  constructor(reason: TiktokQrLoginFailure, message: string, cause?: unknown) {
    super(message, { cause })
    this.name = "TiktokQrLoginError"
    this.reason = reason
  }
}

export type TiktokQrLoginResult = {
  tiktokUserId: string
  session: TiktokPersonalSession
  profile: {
    displayName: string
    username: string | null
    avatar: string | null
  }
}

const nonEmpty = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null

const toQrLoginError = (error: unknown): TiktokQrLoginError => {
  if (error instanceof TiktokQrLoginError) {
    return error
  }
  if (error instanceof TikTokError) {
    if (error.code === "LOGIN_ABORTED") {
      return new TiktokQrLoginError("cancelled", error.message, error)
    }
    if (error.message.includes("Chrome / Chromium not found")) {
      return new TiktokQrLoginError("browserMissing", error.message, error)
    }
    if (
      error.message.includes("Timed out") ||
      error.message.includes("expired")
    ) {
      return new TiktokQrLoginError("expired", error.message, error)
    }
  }
  return new TiktokQrLoginError(
    "failed",
    error instanceof Error ? error.message : "TikTok QR login failed",
    error,
  )
}

/**
 * Runs one QR login in a headless Chrome (TikTok's QR API needs the page's
 * own signatures). `onEvent` reports each QR image (a data URL) and the scan;
 * the promise settles with the new session or a `TiktokQrLoginError`. The
 * Chrome binary comes from `CHROME_PATH` or the usual install paths.
 * `proxyUrl`: Chrome, and the login right after the scan, go out through it,
 * so TikTok sees the account sign in from the proxy's country, the same
 * address every later call of the account uses.
 */
export const runTiktokQrLogin = async (input: {
  onEvent: (event: TiktokQrLoginEvent) => void | Promise<void>
  signal?: AbortSignal
  proxyUrl?: string | null
}): Promise<TiktokQrLoginResult> => {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (input.signal?.aborted) {
    throw new TiktokQrLoginError("cancelled", "QR login was cancelled")
  }
  input.signal?.addEventListener("abort", onAbort, { once: true })
  // A failing `onEvent` (the QR could not be published) ends the login.
  let reportFailed = false
  const report = (event: TiktokQrLoginEvent) => {
    Promise.resolve()
      .then(() => input.onEvent(event))
      .catch(() => {
        reportFailed = true
        controller.abort()
      })
  }

  let credentials: Awaited<ReturnType<typeof loginQR>>
  try {
    credentials = await loginQR({
      signal: controller.signal,
      timeoutMs: TIKTOK_QR_LOGIN_DEADLINE_MS,
      maxRefresh: QR_MAX_REFRESH,
      ...(input.proxyUrl
        ? { proxy: toTiktokQrLoginProxy(input.proxyUrl) }
        : {}),
      onEvent: (event) => {
        if (event.type === "qr") {
          report({
            type: "qr",
            image: event.image,
            expiresAt: event.expiresAt || Date.now() + TIKTOK_QR_LIFETIME_MS,
          })
        } else if (event.type === "scanned") {
          report({ type: "scanned" })
        } else if (event.type === "confirmed") {
          // Only logged: the cookies and signing keys are read next, and a
          // login that never gets past here shows where it stopped.
          logger.info("TikTok QR login confirmed on the phone")
        }
      },
    })
  } catch (error) {
    if (reportFailed) {
      throw new TiktokQrLoginError("failed", "Could not publish the QR code")
    }
    throw toQrLoginError(error)
  } finally {
    input.signal?.removeEventListener("abort", onAbort)
  }

  const ticketGuard = tiktokTicketGuardSchema.safeParse(credentials.ticketGuard)
  if (!ticketGuard.success) {
    throw new TiktokQrLoginError(
      "ticketGuardMissing",
      "TikTok did not provide the request-signing keys; sends would be blocked",
    )
  }
  let api: API
  try {
    api = await createTiktokClient(input.proxyUrl).login(credentials)
  } catch (error) {
    throw toQrLoginError(error)
  }
  const context = api.getContext()
  const userAgent =
    nonEmpty(context.userAgent) ?? nonEmpty(credentials.userAgent)
  if (!userAgent) {
    throw new TiktokQrLoginError(
      "failed",
      "TikTok login returned no user agent",
    )
  }
  const tiktokUserId = String(api.getOwnId())
  return {
    tiktokUserId,
    session: {
      cookies: api.getCookies(),
      deviceId: nonEmpty(context.deviceId) ?? undefined,
      userAgent,
      ticketGuard: ticketGuard.data,
    },
    profile: {
      displayName:
        nonEmpty(api.account.screenName) ??
        nonEmpty(api.account.username) ??
        tiktokUserId,
      username: nonEmpty(api.account.username),
      avatar: nonEmpty(api.account.avatar),
    },
  }
}
