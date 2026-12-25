import {
  integrationTiktokPersonalService,
  TERMINAL_TIKTOK_PERSONAL_QR_STATUSES,
  type TiktokPersonalQrErrorCode,
  tiktokPersonalQrSessionStore,
  userService,
  workspaceMemberService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  buildTiktokPersonalAuth,
  decryptTiktokProxyUrls,
  describeTiktokProxy,
  encryptTiktokProxyUrls,
  readTiktokProxyUrls,
  type TiktokEncryptedProxies,
  type TiktokPersonalAuthValue,
  tiktokActiveProxyIndex,
} from "@chatbotx.io/integration-tiktok-personal"
import {
  findWorkingTiktokProxy,
  lookupTiktokProxyGeo,
} from "@chatbotx.io/integration-tiktok-personal/proxy-check"
import {
  runTiktokQrLogin,
  TIKTOK_QR_LOGIN_DEADLINE_MS,
  TiktokQrLoginError,
} from "@chatbotx.io/integration-tiktok-personal/runtime"
import type { LowJobTiktokPersonalQrLogin } from "@chatbotx.io/worker-config"
import { DelayedError, type Job } from "bullmq"
import { normalizeError } from "universal-error-normalizer"
import { env } from "../env"
import { logger } from "../lib/logger"
import { createTiktokQrVerifyHandler } from "./qr-verify"

/** How often a running login checks whether the user cancelled it. */
const CANCEL_POLL_MS = 2000

/** `tca-js` hands the QR over as a data URL; the session stores bare base64. */
const DATA_URL_PREFIX = /^data:image\/[a-z]+;base64,/

/** Logins running in this process, aborted when the worker shuts down. */
const activeLogins = new Set<AbortController>()

export const abortActiveTiktokQrLogins = (): void => {
  for (const controller of activeLogins) {
    controller.abort()
  }
}

const KNOWN_ERROR_CODES: ReadonlySet<string> =
  new Set<TiktokPersonalQrErrorCode>([
    "channelDuplicated",
    "channelLimitReached",
  ])

const toErrorCode = (error: unknown): TiktokPersonalQrErrorCode =>
  error instanceof ChatbotXException && KNOWN_ERROR_CODES.has(error.code)
    ? (error.code as TiktokPersonalQrErrorCode)
    : "unknown"

/** The login's outcome for a `TiktokQrLoginError`. */
const toLoginOutcome = (
  error: TiktokQrLoginError,
): {
  status: "expired" | "cancelled" | "failed"
  errorCode?: TiktokPersonalQrErrorCode
} => {
  switch (error.reason) {
    case "expired":
    case "cancelled":
      return { status: error.reason }
    case "browserMissing":
    case "ticketGuardMissing":
    case "captchaRequired":
    case "verifyUnsupported":
      return { status: "failed", errorCode: error.reason }
    default:
      return { status: "failed", errorCode: "unknown" }
  }
}

type QrSession = NonNullable<
  Awaited<ReturnType<typeof tiktokPersonalQrSessionStore.getById>>
>

/** How long ago the builder created the login (the queue wait included). */
const ageMs = (session: Pick<QrSession, "createdAt">): number =>
  Date.now() - Date.parse(session.createdAt)

/** Where a login was when it failed, for the logs. */
type LoginStage = "proxy" | "chrome" | "store"

/** The proxy as it may be logged: host and port, never the credentials. */
const describeProxy = (url: string): string => {
  const { host, port, hasAuth } = describeTiktokProxy(url)
  return `${host}:${port}${hasAuth ? " (with login)" : ""}`
}

/** The proxy list a login goes out through, and where to start in it. */
type LoginProxies = { urls: string[]; active: number }

/**
 * The login's proxies: the list given with it (encrypted for this login),
 * or for a re-scan the stored list of that account. Empty: the login goes
 * out through the server (accounts connected before proxies were required).
 */
const loadLoginProxies = async (session: QrSession): Promise<LoginProxies> => {
  if (session.proxy) {
    const urls = await decryptTiktokProxyUrls(
      { qrLoginId: session.id },
      session.proxy as TiktokEncryptedProxies,
    )
    return { urls, active: 0 }
  }
  if (session.rescanAccountId) {
    const row = await integrationTiktokPersonalService.findById({
      id: session.rescanAccountId,
      workspaceId: session.workspaceId,
    })
    const auth = row.auth as TiktokPersonalAuthValue
    const urls = await readTiktokProxyUrls(auth)
    return { urls, active: tiktokActiveProxyIndex(auth, urls.length) }
  }
  return { urls: [], active: 0 }
}

/**
 * Drives one QR login: publishes the QR and the scan to the login's Redis
 * state, then stores the session as a channel of the workspace. Never
 * throws for a login that simply ended (expired, cancelled, the account held
 * elsewhere): that is the login's outcome, not a job failure, and a retry
 * would show the user a QR they did not ask for.
 */
export const processTiktokPersonalQrLogin = async (
  sessionId: string,
): Promise<void> => {
  const session = await tiktokPersonalQrSessionStore.getById(sessionId)
  if (!session || TERMINAL_TIKTOK_PERSONAL_QR_STATUSES.has(session.status)) {
    logger.info(
      {
        qrLoginId: sessionId,
        workspaceId: session?.workspaceId ?? null,
        status: session?.status ?? null,
        errorCode: session?.errorCode ?? null,
        ageMs: session ? ageMs(session) : null,
      },
      "TikTok personal QR login already ended before the worker ran it",
    )
    return
  }
  if (await tiktokPersonalQrSessionStore.isCancelRequested(sessionId)) {
    logger.info(
      {
        qrLoginId: sessionId,
        workspaceId: session.workspaceId,
        ageMs: ageMs(session),
      },
      "TikTok personal QR login cancelled before the worker ran it",
    )
    await tiktokPersonalQrSessionStore.update(sessionId, {
      status: "cancelled",
    })
    return
  }

  const controller = new AbortController()
  activeLogins.add(controller)
  const cancelPoll = setInterval(() => {
    tiktokPersonalQrSessionStore
      .isCancelRequested(sessionId)
      .then((cancelled) => {
        if (cancelled) {
          controller.abort()
        }
      })
      .catch((error: unknown) => {
        logger.warn(
          {
            err: error,
            qrLoginId: sessionId,
            workspaceId: session.workspaceId,
          },
          "Could not check whether the TikTok personal QR login was cancelled",
        )
      })
  }, CANCEL_POLL_MS)

  const logData = { qrLoginId: sessionId, workspaceId: session.workspaceId }
  let stage: LoginStage = "proxy"
  try {
    // Chrome starts behind the first working proxy: TikTok then sees the
    // account sign in from the proxy's country (a login from the server's
    // foreign data centre is held for review and never completes). Each
    // address is vetted again here, and Chrome and the login after the scan
    // connect to the address that passed.
    const proxies = await loadLoginProxies(session)
    const proxyCheckStartedAt = Date.now()
    const picked =
      proxies.urls.length > 0
        ? await findWorkingTiktokProxy(proxies.urls, proxies.active)
        : null
    const proxyCheck = {
      // A re-scan goes out through the account's stored list.
      rescan: Boolean(session.rescanAccountId),
      proxyAttempts: picked?.attempts ?? [],
      proxyCheckMs: Date.now() - proxyCheckStartedAt,
    }
    if (picked?.status === "allDead") {
      logger.warn(
        { ...logData, ...proxyCheck, ageMs: ageMs(session) },
        "No proxy of the TikTok personal QR login answers",
      )
      await tiktokPersonalQrSessionStore.update(sessionId, {
        status: "failed",
        errorCode: "proxyFailed",
      })
      return
    }
    const proxyIndex = picked ? picked.index : null
    const proxy = picked ? picked.proxy : null
    // Chrome runs in the proxy's time zone, not the server's.
    const proxyGeo = proxy
      ? await lookupTiktokProxyGeo(proxy, { logContext: logData })
      : null
    const timezone = proxyGeo?.timezone ?? null

    // The whole login ends here, so after the scan the dialog counts down to it.
    const loginDeadline = new Date(Date.now() + TIKTOK_QR_LOGIN_DEADLINE_MS)
    logger.info(
      {
        ...logData,
        viaProxy: proxy !== null,
        // host:port only: the URL carries the proxy's password.
        proxy: proxy ? describeProxy(proxy.url) : null,
        proxyAddress: proxy?.address ?? null,
        proxyIndex,
        proxyCount: proxies.urls.length,
        proxyExit: proxyGeo,
        timezone,
        ...proxyCheck,
        // Since the builder created the login: the poll ends a login with
        // no QR after 90 s as `qrNotReady`.
        ageMs: ageMs(session),
        // tca-js finds Chrome through it, or the usual install paths.
        chromePath: process.env.CHROME_PATH ?? null,
      },
      "TikTok personal QR login started",
    )
    stage = "chrome"
    const result = await runTiktokQrLogin({
      signal: controller.signal,
      proxy,
      timezone,
      logContext: logData,
      onVerify: createTiktokQrVerifyHandler(sessionId),
      onEvent: async (event) => {
        const written =
          event.type === "qr"
            ? await tiktokPersonalQrSessionStore.update(sessionId, {
                status: "qr",
                qrImage: event.image.replace(DATA_URL_PREFIX, ""),
                qrExpiresAt: new Date(event.expiresAt).toISOString(),
              })
            : await tiktokPersonalQrSessionStore.update(sessionId, {
                status: "scanned",
                qrImage: null,
                qrExpiresAt: loginDeadline.toISOString(),
              })
        // The person does not see this step: the login is gone from Redis
        // (its TTL), or the store kept the state another writer set (the
        // poll ended it, or the person cancelled).
        if (!written) {
          logger.warn(
            { ...logData, event: event.type, ageMs: ageMs(session) },
            "TikTok personal QR login step not shown: the login is no longer in Redis",
          )
          return
        }
        if (written.status !== event.type) {
          logger.warn(
            {
              ...logData,
              event: event.type,
              status: written.status,
              errorCode: written.errorCode ?? null,
              ageMs: ageMs(session),
            },
            "TikTok personal QR login step not shown: the login is in another state",
          )
          return
        }
        logger.info(
          { ...logData, event: event.type, ageMs: ageMs(session) },
          "TikTok personal QR login step published",
        )
      },
    })

    logger.info(
      { ...logData, tiktokUserId: result.tiktokUserId },
      "TikTok personal QR login confirmed; storing the account",
    )
    stage = "store"
    const ownerId = await workspaceMemberService.findOwnerUserIdByWorkspaceId({
      workspaceId: session.workspaceId,
    })
    if (!ownerId) {
      throw new Error(`Workspace ${session.workspaceId} has no owner`)
    }
    const sessionAuth = await buildTiktokPersonalAuth(
      result.tiktokUserId,
      result.session,
    )
    // The account keeps the list the login used, now bound to its own uid,
    // with the proxy that worked in use: every later call goes out the same
    // address TikTok saw at sign-in.
    const auth: TiktokPersonalAuthValue =
      proxyIndex === null
        ? sessionAuth
        : {
            ...sessionAuth,
            proxy: await encryptTiktokProxyUrls(
              { tiktokUserId: result.tiktokUserId },
              proxies.urls,
            ),
            proxyActive: proxyIndex,
          }
    const connected = await integrationTiktokPersonalService.connectFromQr({
      workspaceId: session.workspaceId,
      ownerId,
      actorUserId: session.userId,
      tiktokUserId: result.tiktokUserId,
      auth,
      profile: result.profile,
    })
    // A backup only: the channel is already stored, so a failure here must
    // not report the login as failed.
    try {
      await userService.recordConnectionAuthorization({
        userId: session.userId,
        provider: "tiktokPersonal",
        auth,
        phase: connected.reconnected
          ? "reconnectValidated"
          : "authorizationObtained",
        workspaceId: session.workspaceId,
      })
    } catch (error) {
      logger.warn(
        { err: error, ...logData },
        "Could not back up the TikTok personal authorization",
      )
    }
    const done = await tiktokPersonalQrSessionStore.update(sessionId, {
      status: "connected",
      inboxId: connected.inboxId,
      integrationId: connected.integrationId,
      reconnected: connected.reconnected,
    })
    logger.info(
      {
        ...logData,
        tiktokUserId: result.tiktokUserId,
        integrationId: connected.integrationId,
        inboxId: connected.inboxId,
        reconnected: connected.reconnected,
        // Not `connected`: the login expired in Redis, so the dialog never
        // learns of the account it just made.
        loginStatus: done?.status ?? null,
        ageMs: ageMs(session),
      },
      "TikTok personal account connected by QR",
    )
  } catch (error) {
    if (error instanceof TiktokQrLoginError) {
      const outcome = toLoginOutcome(error)
      logger.info(
        {
          ...logData,
          stage,
          outcome: outcome.status,
          errorCode: outcome.errorCode ?? null,
          reason: error.reason,
          err: error,
          ageMs: ageMs(session),
        },
        "TikTok personal QR login ended",
      )
      const shown = await tiktokPersonalQrSessionStore.update(
        sessionId,
        outcome,
      )
      // A cancel is the person's, or the poll's: it ends a login with no QR
      // after 90 s (`qrNotReady`) or one whose worker went quiet
      // (`expired`). The store keeps whichever came first; that is what the
      // person saw.
      if (
        shown?.status !== outcome.status ||
        (shown.errorCode ?? null) !== (outcome.errorCode ?? null)
      ) {
        logger.warn(
          {
            ...logData,
            outcome: outcome.status,
            shownStatus: shown?.status ?? null,
            shownErrorCode: shown?.errorCode ?? null,
          },
          "TikTok personal QR login had already ended otherwise; the person saw that outcome",
        )
      }
      if (outcome.status === "failed") {
        logger.warn(
          { err: normalizeError(error), ...logData, stage },
          "TikTok personal QR login failed",
        )
      }
      return
    }
    const errorCode = toErrorCode(error)
    logger[errorCode === "unknown" ? "error" : "warn"](
      { err: normalizeError(error), ...logData, stage, errorCode },
      stage === "store"
        ? "Storing a TikTok personal QR login failed"
        : "TikTok personal QR login failed unexpectedly",
    )
    await tiktokPersonalQrSessionStore.update(sessionId, {
      status: "failed",
      errorCode,
    })
  } finally {
    clearInterval(cancelPoll)
    activeLogins.delete(controller)
  }
}

/** How long a login waits when this process already runs its share. */
const QR_LOGIN_DEFER_MS = 5000

/** Logins this process has taken on, counted before their first await. */
let runningLogins = 0

/**
 * Runs one QR login as a `low` job. Each login holds a headless Chrome for up
 * to three minutes, so a process runs at most `TIKTOK_PERSONAL_QR_CONCURRENCY`
 * of them and parks the next one in the delayed set. Parking needs the
 * worker's lock `token`; without one the login runs.
 */
export const runTiktokPersonalQrLoginJob = async (
  job: Pick<Job, "moveToDelayed">,
  token: string | undefined,
  data: LowJobTiktokPersonalQrLogin["data"],
): Promise<void> => {
  if (runningLogins >= env.TIKTOK_PERSONAL_QR_CONCURRENCY && token) {
    logger.info(
      {
        qrLoginId: data.sessionId,
        workspaceId: data.workspaceId,
        running: runningLogins,
        limit: env.TIKTOK_PERSONAL_QR_CONCURRENCY,
        deferMs: QR_LOGIN_DEFER_MS,
      },
      "TikTok personal QR login deferred: this worker runs its share",
    )
    await job.moveToDelayed(Date.now() + QR_LOGIN_DEFER_MS, token)
    throw new DelayedError()
  }
  runningLogins += 1
  try {
    const session = await tiktokPersonalQrSessionStore.getById(data.sessionId)
    if (!session) {
      // Expired, or the builder writes to another Redis (REDIS_CACHE_URL).
      logger.warn(
        { qrLoginId: data.sessionId, workspaceId: data.workspaceId },
        "TikTok personal QR login session not found",
      )
      return
    }
    logger.info(
      {
        qrLoginId: data.sessionId,
        workspaceId: data.workspaceId,
        status: session.status,
        ageMs: ageMs(session),
        running: runningLogins,
        limit: env.TIKTOK_PERSONAL_QR_CONCURRENCY,
        pid: process.pid,
      },
      "TikTok personal QR login picked up",
    )
    if (session.workspaceId !== data.workspaceId) {
      logger.warn(
        { sessionId: data.sessionId, workspaceId: data.workspaceId },
        "TikTok personal QR login job names another workspace",
      )
      return
    }
    await processTiktokPersonalQrLogin(data.sessionId)
  } finally {
    runningLogins -= 1
  }
}
