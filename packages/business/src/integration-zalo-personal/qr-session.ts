import { distributedStore } from "@chatbotx.io/redis"
import { createId } from "@chatbotx.io/utils"
import { z } from "zod"

/**
 * One QR login for a personal Zalo account. The builder starts it and polls
 * it; the worker drives it (it is the process holding the Zalo request) and
 * writes each step here. Lives only in Redis: it is short, and a lost one is
 * just a new scan.
 */
export const zaloPersonalQrStatuses = z.enum([
  /** Queued; the worker has not produced a QR yet. */
  "pending",
  /** A QR image is ready to scan. */
  "qr",
  /** Scanned; waiting for the user to confirm on the phone. */
  "scanned",
  "connected",
  "expired",
  "declined",
  "cancelled",
  "failed",
])
export type ZaloPersonalQrStatus = z.infer<typeof zaloPersonalQrStatuses>

export const TERMINAL_ZALO_PERSONAL_QR_STATUSES: ReadonlySet<ZaloPersonalQrStatus> =
  new Set(["connected", "expired", "declined", "cancelled", "failed"])

/**
 * Why a login `failed`, as a stable code the UI translates: the account is
 * held by another workspace, the workspace has no room for another channel,
 * or anything else.
 */
export const zaloPersonalQrErrorCodes = z.enum([
  "channelDuplicated",
  "channelLimitReached",
  "unknown",
])
export type ZaloPersonalQrErrorCode = z.infer<typeof zaloPersonalQrErrorCodes>

export const zaloPersonalQrSessionSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  userId: z.string(),
  status: zaloPersonalQrStatuses,
  /** Base64 PNG, no `data:` prefix. */
  qrImage: z.string().nullable(),
  qrExpiresAt: z.string().nullable(),
  scannedName: z.string().nullable(),
  scannedAvatar: z.string().nullable(),
  inboxId: z.string().nullable(),
  integrationId: z.string().nullable(),
  reconnected: z.boolean(),
  errorCode: zaloPersonalQrErrorCodes.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})
export type ZaloPersonalQrSession = z.infer<typeof zaloPersonalQrSessionSchema>

/** Long enough for a QR (100 s) plus the phone confirmation, then gone. */
const SESSION_TTL_SECONDS = 10 * 60

const sessionKey = (id: string) => `zalo-personal:qr:${id}`
const cancelKey = (id: string) => `zalo-personal:qr-cancel:${id}`
const currentKey = (workspaceId: string) =>
  `zalo-personal:qr-current:${workspaceId}`

const read = async (id: string): Promise<ZaloPersonalQrSession | null> => {
  const raw = await distributedStore.get<unknown>(sessionKey(id))
  const parsed = zaloPersonalQrSessionSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export const zaloPersonalQrSessionStore = {
  /**
   * Creates a pending login. A workspace runs one at a time: starting a new
   * one asks the previous one to stop, so a closed dialog never leaves a
   * login running behind a fresh one.
   */
  async create(input: {
    workspaceId: string
    userId: string
  }): Promise<ZaloPersonalQrSession> {
    const now = new Date().toISOString()
    const session: ZaloPersonalQrSession = {
      id: createId(),
      workspaceId: input.workspaceId,
      userId: input.userId,
      status: "pending",
      qrImage: null,
      qrExpiresAt: null,
      scannedName: null,
      scannedAvatar: null,
      inboxId: null,
      integrationId: null,
      reconnected: false,
      errorCode: null,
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

  /** The login, only when it belongs to `workspaceId`. */
  async get(props: {
    id: string
    workspaceId: string
  }): Promise<ZaloPersonalQrSession | null> {
    const session = await read(props.id)
    return session?.workspaceId === props.workspaceId ? session : null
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
      Omit<ZaloPersonalQrSession, "id" | "workspaceId" | "userId" | "createdAt">
    >,
  ): Promise<ZaloPersonalQrSession | null> {
    const current = await read(id)
    if (!current) {
      return null
    }
    const connectedAfterCancel =
      current.status === "cancelled" && patch.status === "connected"
    if (
      TERMINAL_ZALO_PERSONAL_QR_STATUSES.has(current.status) &&
      !connectedAfterCancel
    ) {
      return current
    }
    const next: ZaloPersonalQrSession = {
      ...current,
      ...patch,
      // A finished login drops its QR: it must not be scanned any more.
      ...(patch.status && TERMINAL_ZALO_PERSONAL_QR_STATUSES.has(patch.status)
        ? { qrImage: null }
        : {}),
      updatedAt: new Date().toISOString(),
    }
    await distributedStore.put(sessionKey(id), next, SESSION_TTL_SECONDS)
    return next
  },

  async requestCancel(id: string): Promise<void> {
    await distributedStore.put(cancelKey(id), true, SESSION_TTL_SECONDS)
  },

  async isCancelRequested(id: string): Promise<boolean> {
    return await distributedStore.exists(cancelKey(id))
  },
}
