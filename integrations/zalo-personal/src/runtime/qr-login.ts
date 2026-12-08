import { type API, LoginQRCallbackEventType } from "zca-js"
import { fetchZaloProfile } from "../handlers/contact"
import { createZaloClient } from "../lib/client"
import type { ZaloPersonalSession } from "../schema"

/** Zalo's QR codes live 100 seconds (zca-js `loginQR`). */
export const ZALO_QR_LIFETIME_MS = 100_000

/** Upper bound for one whole login: scan, confirm on the phone, log in. */
const QR_LOGIN_DEADLINE_MS = 3 * 60 * 1000

export type ZaloQrLoginEvent =
  | { type: "qr"; image: string; expiresAt: number }
  | { type: "scanned"; displayName: string | null; avatar: string | null }

export type ZaloQrLoginFailure = "expired" | "declined" | "cancelled" | "failed"

export class ZaloQrLoginError extends Error {
  readonly reason: ZaloQrLoginFailure

  constructor(reason: ZaloQrLoginFailure, message: string, cause?: unknown) {
    super(message, { cause })
    this.name = "ZaloQrLoginError"
    this.reason = reason
  }
}

export type ZaloQrLoginResult = {
  zaloUserId: string
  session: ZaloPersonalSession
  profile: {
    displayName: string
    avatar: string | null
    phoneNumber: string | null
  }
}

const nonEmpty = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null

/**
 * Runs one QR login. `onEvent` reports the QR image (base64 PNG) and the
 * scan; the promise settles with the new session or a `ZaloQrLoginError`.
 * A QR that expires is not renewed here: the caller starts a new login, so
 * an abandoned dialog never keeps a login running. `proxyUrl`: a re-scan of
 * a channel that has its own proxy logs in through it, so the new session
 * starts from the address it will be used from.
 */
export const runZaloQrLogin = async (input: {
  onEvent: (event: ZaloQrLoginEvent) => void | Promise<void>
  signal?: AbortSignal
  proxyUrl?: string | null
}): Promise<ZaloQrLoginResult> => {
  let failure: ZaloQrLoginFailure | null = null
  let abortLogin: (() => unknown) | null = null
  // A holder, not a `let`: it is filled inside the callback, which TypeScript
  // cannot see when it narrows a local after the `await`.
  const received: {
    credentials: Omit<ZaloPersonalSession, "language"> | null
  } = { credentials: null }

  // Ends the wait even when zca-js hangs before its first callback (Zalo
  // unreachable), when there is no `abort` action to call yet.
  let rejectStopped: (error: ZaloQrLoginError) => void = () => undefined
  const stopped = new Promise<never>((_, reject) => {
    rejectStopped = reject
  })
  // A stop after the login already settled must not be an unhandled rejection.
  stopped.catch(() => undefined)

  const stopWith = (reason: ZaloQrLoginFailure) => {
    failure ??= reason
    abortLogin?.()
    rejectStopped(
      new ZaloQrLoginError(failure, `Zalo QR login ended: ${failure}`),
    )
  }

  // zca-js does not await its callback: a failing `onEvent` (the QR could not
  // be published) must end the login instead of becoming an unhandled rejection.
  const report = (event: ZaloQrLoginEvent) => {
    Promise.resolve()
      .then(() => input.onEvent(event))
      .catch(() => stopWith("failed"))
  }

  const onAbort = () => stopWith("cancelled")
  if (input.signal?.aborted) {
    throw new ZaloQrLoginError("cancelled", "QR login was cancelled")
  }
  input.signal?.addEventListener("abort", onAbort, { once: true })
  const deadline = setTimeout(() => stopWith("expired"), QR_LOGIN_DEADLINE_MS)

  let api: API
  try {
    const login = createZaloClient(input.proxyUrl).loginQR({}, (event) => {
      if (event.actions) {
        abortLogin = event.actions.abort
      }
      if (failure) {
        abortLogin?.()
        return
      }
      switch (event.type) {
        case LoginQRCallbackEventType.QRCodeGenerated:
          report({
            type: "qr",
            image: event.data.image,
            expiresAt: Date.now() + ZALO_QR_LIFETIME_MS,
          })
          return
        case LoginQRCallbackEventType.QRCodeScanned:
          report({
            type: "scanned",
            displayName: nonEmpty(event.data.display_name),
            avatar: nonEmpty(event.data.avatar),
          })
          return
        case LoginQRCallbackEventType.QRCodeExpired:
          stopWith("expired")
          return
        case LoginQRCallbackEventType.QRCodeDeclined:
          stopWith("declined")
          return
        case LoginQRCallbackEventType.GotLoginInfo:
          received.credentials = {
            cookie: event.data
              .cookie as unknown as ZaloPersonalSession["cookie"],
            imei: event.data.imei,
            userAgent: event.data.userAgent,
          }
          return
        default:
          return
      }
    })
    // Settles after `stopped` won the race: nobody awaits it any more.
    login.catch(() => undefined)
    api = await Promise.race([login, stopped])
  } catch (error) {
    if (error instanceof ZaloQrLoginError) {
      throw error
    }
    throw new ZaloQrLoginError(
      failure ?? "failed",
      `Zalo QR login ended: ${failure ?? "failed"}`,
      error,
    )
  } finally {
    clearTimeout(deadline)
    input.signal?.removeEventListener("abort", onAbort)
  }

  if (failure) {
    throw new ZaloQrLoginError(failure, `Zalo QR login ended: ${failure}`)
  }
  if (!received.credentials) {
    throw new ZaloQrLoginError("failed", "Zalo did not return a session")
  }
  const session: ZaloPersonalSession = {
    ...received.credentials,
    language: "vi",
  }
  const zaloUserId = String(api.getOwnId())
  const profile = await fetchZaloProfile(api, zaloUserId).catch(() => undefined)
  return {
    zaloUserId,
    session,
    profile: {
      displayName:
        nonEmpty(profile?.displayName) ??
        nonEmpty(profile?.zaloName) ??
        zaloUserId,
      avatar: nonEmpty(profile?.avatar),
      phoneNumber: nonEmpty(profile?.phoneNumber),
    },
  }
}
