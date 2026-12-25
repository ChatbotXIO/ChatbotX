import { toLogSafeError } from "@chatbotx.io/logger"
import {
  type API,
  type Credentials,
  loginQR,
  type QrLoginPage,
  TikTokError,
} from "tca-js"
import { createTiktokClient } from "../lib/client"
import { logger } from "../lib/logger"
import { toTiktokQrLoginProxy, type VettedTiktokProxy } from "../lib/proxy"
import type { TiktokPersonalSession } from "../schema"
import { tiktokTicketGuardSchema } from "../schema"
import {
  probeTiktokQrBrowser,
  snapshotTiktokQrPage,
  summarizeTiktokPassportResponse,
} from "./qr-diagnostics"
import { TiktokQrVerifier, type TiktokVerifyMethod } from "./qr-verify"

/** Upper bound for one whole login: scan, confirm on the phone, log in. */
export const TIKTOK_QR_LOGIN_DEADLINE_MS = 3 * 60 * 1000
/**
 * Once TikTok asks to verify the identity, the login gets this long from
 * then: time to open the email or SMS, type the code, and try again.
 */
export const TIKTOK_QR_VERIFY_DEADLINE_MS = 10 * 60 * 1000

/**
 * How long TikTok's identity check may take to show after the scan: its
 * script loads from another host, slower through a far proxy.
 */
const VERIFY_SHOW_TIMEOUT_MS = 30_000

/** TikTok's QR-check errors: verify the identity in the page / solve a captcha. */
const IDV_REQUIRED = 2135
const CAPTCHA_REQUIRED = 2022
/** A TikTok QR lives about a minute; the page renews it this many times. */
const QR_MAX_REFRESH = 2
/**
 * No QR after this long is logged as a warning: the poll ends a login with
 * no QR at 90 s (`qrNotReady`), so the log says the page was still loading.
 */
const NO_QR_WARN_MS = 45_000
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
  /** TikTok wants a captcha solved after the scan: nobody can, headless. */
  | "captchaRequired"
  /** TikTok wants another check after the scan that this cannot drive. */
  | "verifyUnsupported"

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

/** The names of the cookies a login handed over, never their values. */
const cookieNamesOf = (cookies: Credentials["cookies"]): string[] => {
  if (typeof cookies === "string") {
    return cookies
      .split(";")
      .map((pair) => pair.split("=")[0]?.trim() ?? "")
      .filter(Boolean)
  }
  return Array.isArray(cookies)
    ? cookies.map((cookie) => cookie.name)
    : Object.keys(cookies)
}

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
 * Handles TikTok's identity check after the scan: given the methods TikTok
 * offers and the verifier driving its page, it lets the person pick one and
 * type the code or password, until the login ends (`signal`). The login
 * then completes by itself once TikTok accepts the check.
 */
export type TiktokQrVerifyHandler = (input: {
  verifier: TiktokQrVerifier
  methods: TiktokVerifyMethod[]
  deadline: Date
  signal: AbortSignal
}) => Promise<void>

/**
 * Runs one QR login in a headless Chrome (TikTok's QR API needs the page's
 * own signatures). `onEvent` reports each QR image (a data URL) and the scan;
 * the promise settles with the new session or a `TiktokQrLoginError`. The
 * Chrome binary comes from `CHROME_PATH` or the usual install paths.
 * `proxy`: Chrome, and the login right after the scan, go out through it
 * (to the address it was vetted at), so TikTok sees the account sign in from
 * the proxy's country, the same address every later call of the account uses.
 */
export const runTiktokQrLogin = async (input: {
  onEvent: (event: TiktokQrLoginEvent) => void | Promise<void>
  /** Without one, a login TikTok wants verified fails as `verifyUnsupported`. */
  onVerify?: TiktokQrVerifyHandler
  signal?: AbortSignal
  proxy?: VettedTiktokProxy | null
  /** The proxy's time zone (`lookupTiktokProxyTimezone`): Chrome runs in it. */
  timezone?: string | null
  /** Fields every log line of this login carries (e.g. the login's id). */
  logContext?: Record<string, unknown>
}): Promise<TiktokQrLoginResult> => {
  const log = input.logContext ? logger.child(input.logContext) : logger
  const startedAt = Date.now()
  const elapsedMs = () => Date.now() - startedAt
  // How far the login got, logged with its end: which step it stopped at.
  const progress = {
    qrCount: 0,
    scanned: false,
    /** TikTok's first QR-check error (2135 identity check, 2022 captcha…). */
    qrErrorCode: null as number | null,
    verifying: false,
    confirmed: false,
  }
  const controller = new AbortController()
  // Ends the identity check's handler with the login, however it ends.
  const verifyController = new AbortController()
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
      .catch((error: unknown) => {
        log.error(
          { err: error, event: event.type, elapsedMs: elapsedMs() },
          "Could not publish a TikTok QR login step; ending the login",
        )
        reportFailed = true
        controller.abort()
      })
  }

  // Why the login was ended from here (TikTok asked for something it cannot get).
  let failure: { reason: TiktokQrLoginFailure; message: string } | null = null
  const fail = (reason: TiktokQrLoginFailure, message: string) => {
    failure ??= { reason, message }
    controller.abort()
  }
  let page: QrLoginPage | null = null
  let verifying = false
  const startVerify = (loginPage: QrLoginPage) => {
    const deadline = new Date(Date.now() + TIKTOK_QR_VERIFY_DEADLINE_MS)
    loginPage.extendTimeout(TIKTOK_QR_VERIFY_DEADLINE_MS)
    const verifier = new TiktokQrVerifier(loginPage)
    log.info("TikTok asks to verify the identity after the QR scan")
    verifier
      .waitForMethods(VERIFY_SHOW_TIMEOUT_MS)
      .then(async (methods) => {
        log.info(
          {
            methods: methods.map((method) => ({
              kind: method.kind,
              label: method.label,
            })),
          },
          "TikTok identity check methods offered",
        )
        if (methods.length === 0) {
          // What the page shows instead: which check TikTok asks for.
          log.warn(
            { page: await snapshotTiktokQrPage(loginPage) },
            "TikTok's identity check did not show; the page at that moment",
          )
        }
        if (methods.length === 0 || !input.onVerify) {
          fail("verifyUnsupported", "TikTok's identity check did not show")
          return
        }
        await input.onVerify({
          verifier,
          methods,
          deadline,
          signal: verifyController.signal,
        })
      })
      .catch((error: unknown) => {
        log.warn({ err: error }, "TikTok identity check handler failed")
        fail("verifyUnsupported", "TikTok's identity check could not be driven")
      })
  }
  const onQrError = (errorCode: number) => {
    if (verifying) {
      return
    }
    verifying = true
    progress.qrErrorCode = errorCode
    if (errorCode === IDV_REQUIRED && page) {
      progress.verifying = true
      startVerify(page)
      return
    }
    if (errorCode === CAPTCHA_REQUIRED) {
      fail("captchaRequired", "TikTok asks for a captcha after the QR scan")
      return
    }
    fail(
      "verifyUnsupported",
      `TikTok answered the QR check with error ${errorCode}`,
    )
  }

  // Once the page shows its first QR, what it tells a site about this
  // browser is logged: the facts TikTok judges the login by.
  let probed = false
  const probeBrowser = () => {
    if (probed || !page) {
      return
    }
    probed = true
    probeTiktokQrBrowser(page)
      .then((browser) => {
        log.info(
          { browser, elapsedMs: elapsedMs() },
          browser
            ? "TikTok QR login browser as the page sees it"
            : "TikTok QR login page did not answer the browser probe",
        )
      })
      // Never rejects: a failed probe resolves `null`, logged above.
      .catch(() => undefined)
  }

  log.info(
    {
      viaProxy: Boolean(input.proxy),
      timezone: input.timezone ?? null,
      deadlineMs: TIKTOK_QR_LOGIN_DEADLINE_MS,
      maxRefresh: QR_MAX_REFRESH,
      verifyHandled: Boolean(input.onVerify),
    },
    "Opening TikTok's QR login page in Chrome",
  )
  const noQrTimer = setTimeout(() => {
    if (progress.qrCount === 0) {
      log.warn(
        { pageOpened: page !== null, elapsedMs: elapsedMs() },
        "No TikTok QR code yet: Chrome or TikTok's page is still loading",
      )
    }
  }, NO_QR_WARN_MS)
  noQrTimer.unref?.()
  let credentials: Awaited<ReturnType<typeof loginQR>>
  try {
    credentials = await loginQR({
      signal: controller.signal,
      timeoutMs: TIKTOK_QR_LOGIN_DEADLINE_MS,
      maxRefresh: QR_MAX_REFRESH,
      ...(input.proxy
        ? { proxy: toTiktokQrLoginProxy(input.proxy, input.timezone) }
        : {}),
      onPage: (loginPage) => {
        page = loginPage
        log.info({ elapsedMs: elapsedMs() }, "TikTok QR login page opened")
        // Every TikTok sign-in answer but the QR polls (identity check,
        // codes sent, login), as code and description only.
        loginPage.onResponse((url, body) => {
          log.info(
            { tiktok: summarizeTiktokPassportResponse(url, body) },
            "TikTok passport answer during the QR login",
          )
        })
      },
      onEvent: (event) => {
        if (event.type === "qrError") {
          log.info(
            {
              errorCode: event.errorCode,
              description: event.description,
              elapsedMs: elapsedMs(),
            },
            "TikTok QR check answered with an error",
          )
          onQrError(event.errorCode)
        } else if (event.type === "qr") {
          progress.qrCount += 1
          log.info(
            {
              qrCount: progress.qrCount,
              expiresAt: event.expiresAt || null,
              elapsedMs: elapsedMs(),
            },
            "TikTok QR code shown",
          )
          probeBrowser()
          report({
            type: "qr",
            image: event.image,
            expiresAt: event.expiresAt || Date.now() + TIKTOK_QR_LIFETIME_MS,
          })
        } else if (event.type === "scanned") {
          progress.scanned = true
          log.info(
            { elapsedMs: elapsedMs() },
            "TikTok QR code scanned on the phone",
          )
          report({ type: "scanned" })
        } else if (event.type === "confirmed") {
          // Only logged: the cookies and signing keys are read next, and a
          // login that never gets past here shows where it stopped.
          progress.confirmed = true
          log.info(
            { elapsedMs: elapsedMs() },
            "TikTok QR login confirmed on the phone",
          )
        }
      },
    })
  } catch (error) {
    // Where the login stopped and why, whatever ends it: the one line to
    // read first for a failed login.
    log.info(
      {
        err: toLogSafeError(error),
        progress,
        decided: failure,
        cancelledByCaller: Boolean(input.signal?.aborted),
        publishFailed: reportFailed,
        elapsedMs: elapsedMs(),
      },
      "TikTok QR login stopped before handing over a session",
    )
    if (reportFailed) {
      throw new TiktokQrLoginError("failed", "Could not publish the QR code")
    }
    // A failure decided here wins over the abort it caused.
    const decided = failure as {
      reason: TiktokQrLoginFailure
      message: string
    } | null
    if (decided && !input.signal?.aborted) {
      throw new TiktokQrLoginError(decided.reason, decided.message, error)
    }
    throw toQrLoginError(error)
  } finally {
    clearTimeout(noQrTimer)
    verifyController.abort()
    input.signal?.removeEventListener("abort", onAbort)
  }

  log.info(
    {
      cookieNames: cookieNamesOf(credentials.cookies),
      hasTicketGuard: Boolean(credentials.ticketGuard),
      hasUserAgent: Boolean(nonEmpty(credentials.userAgent)),
      elapsedMs: elapsedMs(),
    },
    "TikTok QR login handed over the session",
  )
  const ticketGuard = tiktokTicketGuardSchema.safeParse(credentials.ticketGuard)
  if (!ticketGuard.success) {
    log.warn(
      {
        issues: ticketGuard.error.issues.map((issue) => ({
          path: issue.path.join("."),
          code: issue.code,
        })),
      },
      "TikTok QR login handed over no usable request-signing keys",
    )
    throw new TiktokQrLoginError(
      "ticketGuardMissing",
      "TikTok did not provide the request-signing keys; sends would be blocked",
    )
  }
  let api: API
  try {
    api = await createTiktokClient(input.proxy).login(credentials)
  } catch (error) {
    log.warn(
      {
        err: toLogSafeError(error),
        viaProxy: Boolean(input.proxy),
        elapsedMs: elapsedMs(),
      },
      "Logging in with the TikTok QR session failed",
    )
    throw toQrLoginError(error)
  }
  const context = api.getContext()
  const userAgent =
    nonEmpty(context.userAgent) ?? nonEmpty(credentials.userAgent)
  if (!userAgent) {
    log.warn("TikTok login after the QR scan returned no user agent")
    throw new TiktokQrLoginError(
      "failed",
      "TikTok login returned no user agent",
    )
  }
  const tiktokUserId = String(api.getOwnId())
  log.info(
    {
      tiktokUserId,
      hasDeviceId: Boolean(nonEmpty(context.deviceId)),
      hasUsername: Boolean(nonEmpty(api.account.username)),
      elapsedMs: elapsedMs(),
    },
    "Logged in with the TikTok QR session",
  )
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
