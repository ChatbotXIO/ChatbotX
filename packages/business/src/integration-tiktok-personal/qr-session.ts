import { distributedStore } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import { z } from "zod"
import { logger } from "../logger"

/**
 * One QR login for a personal TikTok account. The builder starts it and polls
 * it; the worker drives it (it runs the headless Chrome showing TikTok's QR
 * page) and writes each step here. Lives only in Redis: it is short, and a lost one is
 * just a new scan.
 */
export const tiktokPersonalQrStatuses = z.enum([
  /** Queued; the worker has not produced a QR yet. */
  "pending",
  /** A QR image is ready to scan. */
  "qr",
  /** Scanned; waiting for the user to confirm on the phone. */
  "scanned",
  /**
   * TikTok asks to verify the identity (a code sent to the email or phone,
   * or the password) before it lets the scan in: see `verify`.
   */
  "verify",
  "connected",
  "expired",
  "cancelled",
  "failed",
])
export type TiktokPersonalQrStatus = z.infer<typeof tiktokPersonalQrStatuses>

export const TERMINAL_TIKTOK_PERSONAL_QR_STATUSES: ReadonlySet<TiktokPersonalQrStatus> =
  new Set(["connected", "expired", "cancelled", "failed"])

/**
 * Why a login `failed`, as a stable code the UI translates: the account is
 * held by another workspace, the workspace has no room for another channel,
 * or anything else.
 */
export const tiktokPersonalQrErrorCodes = z.enum([
  "channelDuplicated",
  "channelLimitReached",
  /** No QR within `PENDING_TIMEOUT_MS`: no worker picked the login up, or TikTok did not answer. */
  "qrNotReady",
  /** The worker has no Chrome / Chromium to show TikTok's QR page with. */
  "browserMissing",
  /** TikTok did not hand over the keys it signs sends with: try again. */
  "ticketGuardMissing",
  /** None of the login's proxies answered, so the QR page could not load. */
  "proxyFailed",
  /** TikTok asked for a captcha after the scan, which cannot be solved here. */
  "captchaRequired",
  /** TikTok asked for a check after the scan that cannot be done here. */
  "verifyUnsupported",
  "unknown",
])
export type TiktokPersonalQrErrorCode = z.infer<
  typeof tiktokPersonalQrErrorCodes
>

/** How TikTok can verify the identity (`other`: one that cannot be done here). */
export const tiktokPersonalVerifyMethodKinds = z.enum([
  "email",
  "sms",
  "password",
  "totp",
  "pin",
  "other",
])
export type TiktokPersonalVerifyMethodKind = z.infer<
  typeof tiktokPersonalVerifyMethodKinds
>

/** Why the last verification step did not pass. */
export const tiktokPersonalVerifyErrorReasons = z.enum([
  "tooManyAttempts",
  "rejected",
  "notSent",
  "timeout",
  "unsupported",
  "pageChanged",
])
export type TiktokPersonalVerifyErrorReason = z.infer<
  typeof tiktokPersonalVerifyErrorReasons
>

/** TikTok's identity check, while the login is `verify`. */
export const tiktokPersonalVerifyStateSchema = z.object({
  /** What TikTok offers, in its order (`index` is what a choice names). */
  methods: z.array(
    z.object({
      index: z.number().int().min(0),
      kind: tiktokPersonalVerifyMethodKinds,
      label: z.string(),
      hint: z.string().nullable(),
    }),
  ),
  /** The method opened, if any. */
  step: z
    .object({
      method: z.number().int().min(0),
      kind: tiktokPersonalVerifyMethodKinds,
      /** A code went to the email or phone. */
      codeSent: z.boolean(),
      /** TikTok accepted the code or password; the login is finishing. */
      accepted: z.boolean(),
    })
    .nullable(),
  error: z
    .object({
      reason: tiktokPersonalVerifyErrorReasons,
      /** TikTok's own message, when it gave one. */
      detail: z.string().nullable(),
    })
    .nullable(),
  /** A choice or a value was sent and the worker has not finished it yet. */
  pending: z.boolean(),
})
export type TiktokPersonalVerifyState = z.infer<
  typeof tiktokPersonalVerifyStateSchema
>

/**
 * What the person asks the worker to do in TikTok's check. `submit` carries
 * the code or password encrypted for the login.
 */
export const tiktokPersonalVerifyCommandSchema = z.discriminatedUnion(
  "action",
  [
    z.object({ action: z.literal("choose"), method: z.number().int().min(0) }),
    z.object({ action: z.literal("resend") }),
    z.object({ action: z.literal("back") }),
    z.object({
      action: z.literal("submit"),
      value: z.record(z.string(), z.unknown()),
    }),
  ],
)
export type TiktokPersonalVerifyCommand = z.infer<
  typeof tiktokPersonalVerifyCommandSchema
>

export const tiktokPersonalQrSessionSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  userId: z.string(),
  status: tiktokPersonalQrStatuses,
  /** Base64 PNG, no `data:` prefix. */
  qrImage: z.string().nullable(),
  qrExpiresAt: z.string().nullable(),
  /**
   * The proxy list the login goes out through, encrypted for this login's
   * id (only the worker decrypts it). Null for a re-scan, which uses the
   * proxies of `rescanAccountId`. Never returned to a client.
   */
  proxy: z.record(z.string(), z.unknown()).nullable().default(null),
  /** Re-scan of this account: the login goes through its stored proxies. */
  rescanAccountId: z.string().nullable().default(null),
  inboxId: z.string().nullable(),
  integrationId: z.string().nullable(),
  reconnected: z.boolean(),
  errorCode: tiktokPersonalQrErrorCodes.nullable(),
  verify: tiktokPersonalVerifyStateSchema.nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type TiktokPersonalQrSession = z.infer<
  typeof tiktokPersonalQrSessionSchema
>

/** Long enough for a few QRs (a minute each) plus the confirmation, then gone. */
const SESSION_TTL_SECONDS = 10 * 60

/**
 * A worker starts Chrome and shows the QR within seconds. A login still
 * `pending` after this long will never get one (no worker consumes the queue,
 * or TikTok is unreachable from it), so a reader ends it instead of polling
 * forever.
 */
const PENDING_TIMEOUT_MS = 90 * 1000

const isStalePending = (session: TiktokPersonalQrSession): boolean =>
  session.status === "pending" &&
  Date.now() - Date.parse(session.createdAt) > PENDING_TIMEOUT_MS

/**
 * How long past `qrExpiresAt` a QR or a scan may stay unanswered. The worker
 * swaps in a new QR before the old one runs out and ends a scan at its own
 * deadline (which `qrExpiresAt` carries), so a login still `qr` or `scanned`
 * this long after it lost its worker: the process was restarted or killed
 * mid-login (a deploy, `tsx --watch`) and nobody will ever finish it.
 */
const ORPHANED_GRACE_MS = 30 * 1000

const isOrphaned = (session: TiktokPersonalQrSession): boolean =>
  (session.status === "qr" ||
    session.status === "scanned" ||
    session.status === "verify") &&
  session.qrExpiresAt !== null &&
  Date.now() - Date.parse(session.qrExpiresAt) > ORPHANED_GRACE_MS

const sessionKey = (id: string) => `tiktok-personal:qr:${id}`
const cancelKey = (id: string) => `tiktok-personal:qr-cancel:${id}`
const verifyCommandKey = (id: string) =>
  `tiktok-personal:qr-verify-command:${id}`
/** A step not picked up by then is dropped (its login is gone). */
const VERIFY_COMMAND_TTL_SECONDS = 2 * 60
const currentKey = (workspaceId: string) =>
  `tiktok-personal:qr-current:${workspaceId}`

const read = async (id: string): Promise<TiktokPersonalQrSession | null> => {
  const raw = await distributedStore.get<unknown>(sessionKey(id))
  const parsed = tiktokPersonalQrSessionSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export const tiktokPersonalQrSessionStore = {
  /**
   * Creates a pending login. A workspace runs one at a time: starting a new
   * one asks the previous one to stop, so a closed dialog never leaves a
   * login running behind a fresh one.
   */
  async create(input: {
    workspaceId: string
    userId: string
    /**
     * Encrypts the login's proxy list for the new login's id (it binds the
     * blob to the login). Leave out for a re-scan (`rescanAccountId`).
     */
    encryptProxy?: (loginId: string) => Promise<Record<string, unknown>>
    rescanAccountId?: string | null
  }): Promise<TiktokPersonalQrSession> {
    const now = new Date().toISOString()
    const id = createId()
    const session: TiktokPersonalQrSession = {
      id,
      workspaceId: input.workspaceId,
      userId: input.userId,
      status: "pending",
      qrImage: null,
      qrExpiresAt: null,
      proxy: input.encryptProxy ? await input.encryptProxy(id) : null,
      rescanAccountId: input.rescanAccountId ?? null,
      inboxId: null,
      integrationId: null,
      reconnected: false,
      errorCode: null,
      verify: null,
      createdAt: now,
      updatedAt: now,
    }
    const previousId = await distributedStore.get<string>(
      currentKey(input.workspaceId),
    )
    if (previousId) {
      await this.requestCancel(previousId)
    }
    await distributedStore.put(
      sessionKey(session.id),
      session,
      SESSION_TTL_SECONDS,
    )
    await distributedStore.put(
      currentKey(input.workspaceId),
      session.id,
      SESSION_TTL_SECONDS,
    )
    return session
  },

  /**
   * The login, only when it belongs to `workspaceId`. A login stuck in
   * `pending` ends here as `failed` (`qrNotReady`), and one left `qr` or
   * `scanned` past its deadline by a worker that died ends as `expired`; both
   * ask a late worker to stop, so a poller sees an outcome instead of waiting
   * forever.
   */
  async get(props: {
    id: string
    workspaceId: string
  }): Promise<TiktokPersonalQrSession | null> {
    const session = await read(props.id)
    if (session?.workspaceId !== props.workspaceId) {
      return null
    }
    if (isStalePending(session)) {
      logger.warn(
        {
          qrLoginId: session.id,
          workspaceId: session.workspaceId,
          ageMs: Date.now() - Date.parse(session.createdAt),
          timeoutMs: PENDING_TIMEOUT_MS,
        },
        "TikTok personal QR login showed no QR in time; ending it as qrNotReady",
      )
      await this.requestCancel(session.id)
      return (
        (await this.update(session.id, {
          status: "failed",
          errorCode: "qrNotReady",
        })) ?? session
      )
    }
    if (isOrphaned(session)) {
      logger.warn(
        {
          qrLoginId: session.id,
          workspaceId: session.workspaceId,
          status: session.status,
          qrExpiresAt: session.qrExpiresAt,
          updatedAt: session.updatedAt,
        },
        "TikTok personal QR login got no update past its deadline; ending it as expired",
      )
      await this.requestCancel(session.id)
      return (await this.update(session.id, { status: "expired" })) ?? session
    }
    return session
  },

  /** For the worker, which already holds the id it was given. */
  getById: read,

  /**
   * Writes a step. A login that already ended is never moved again, so a
   * late QR event cannot reopen a cancelled or connected login. The one
   * exception is `connected` over `cancelled`: a cancel that lands while the
   * worker is already storing the account cannot undo it, and the login must
   * report the inbox that now exists.
   */
  async update(
    id: string,
    patch: Partial<
      Omit<
        TiktokPersonalQrSession,
        "id" | "workspaceId" | "userId" | "createdAt"
      >
    >,
  ): Promise<TiktokPersonalQrSession | null> {
    const current = await read(id)
    if (!current) {
      return null
    }
    const connectedAfterCancel =
      current.status === "cancelled" && patch.status === "connected"
    if (
      TERMINAL_TIKTOK_PERSONAL_QR_STATUSES.has(current.status) &&
      !connectedAfterCancel
    ) {
      return current
    }
    const next: TiktokPersonalQrSession = {
      ...current,
      ...patch,
      // A finished login drops its QR: it must not be scanned any more.
      ...(patch.status && TERMINAL_TIKTOK_PERSONAL_QR_STATUSES.has(patch.status)
        ? { qrImage: null }
        : {}),
      updatedAt: new Date().toISOString(),
    }
    await distributedStore.put(sessionKey(id), next, SESSION_TTL_SECONDS)
    return next
  },

  /**
   * Hands the worker one step of TikTok's identity check and marks the check
   * busy until the worker reports back. One step at a time: a new one
   * replaces a step not yet picked up.
   */
  async sendVerifyCommand(
    id: string,
    command: TiktokPersonalVerifyCommand,
  ): Promise<TiktokPersonalQrSession | null> {
    const current = await read(id)
    if (!(current?.status === "verify" && current.verify)) {
      return current
    }
    await distributedStore.put(
      verifyCommandKey(id),
      command,
      VERIFY_COMMAND_TTL_SECONDS,
    )
    return await this.update(id, {
      verify: { ...current.verify, pending: true, error: null },
    })
  },

  /** For the worker: the step waiting, read once. */
  async takeVerifyCommand(
    id: string,
  ): Promise<TiktokPersonalVerifyCommand | null> {
    const raw = await distributedStore.take<unknown>(verifyCommandKey(id))
    const parsed = tiktokPersonalVerifyCommandSchema.safeParse(raw)
    return parsed.success ? parsed.data : null
  },

  async requestCancel(id: string): Promise<void> {
    await distributedStore.put(cancelKey(id), true, SESSION_TTL_SECONDS)
  },

  async isCancelRequested(id: string): Promise<boolean> {
    return await distributedStore.exists(cancelKey(id))
  },
}
