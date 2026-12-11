import {
  type TiktokConversionEventCursor,
  tiktokEventsRepository,
} from "@chatbotx.io/database/repositories"
import type {
  TiktokConversionEventModel,
  TiktokEventsConnectionModel,
} from "@chatbotx.io/database/types"
import { encryptedDataSchema, encryptUtils } from "@chatbotx.io/encryption"
import { trackTiktokEvents } from "@chatbotx.io/integration-tiktok/apis/events"
import { z } from "zod"
import { isPlatformFeatureEnabled } from "../enterprise/tenant/platform-features"
import {
  ChatbotXException,
  notFoundException,
  validationException,
} from "../errors"

/** TikTok pixel codes are upper-case letters and digits (`C4ABCD…`). */
const PIXEL_CODE = /^[A-Z0-9]{10,40}$/
const TEST_EVENT_CODE = /^[A-Za-z0-9_-]{1,64}$/
const EVENTS_MAX_PER_PAGE = 100
const NUMERIC_ID = /^\d+$/

const accessTokenEnvelope = z.object({ accessToken: z.string().min(1) })

/** The TikTok Events switch is off for the platform (`/admin/platform-features`). */
export const tiktokEventsDisabledException = () =>
  new ChatbotXException(
    "TikTok Events is not enabled on this platform.",
    "featureDisabled",
    403,
  )

export const isTiktokEventsEnabled = () =>
  isPlatformFeatureEnabled("tiktokOrderEvents")

export const assertTiktokEventsEnabled = async () => {
  if (!(await isTiktokEventsEnabled())) {
    throw tiktokEventsDisabledException()
  }
}

/** What a member and the API see of the connection: never the token. */
export type TiktokEventsConnectionView = {
  connected: boolean
  pixelCode: string | null
  testEventCode: string | null
  sendAllOrders: boolean
  connectedAt: Date | null
}

const viewOf = (
  connection: TiktokEventsConnectionModel | null,
): TiktokEventsConnectionView => ({
  connected: Boolean(connection),
  pixelCode: connection?.pixelCode ?? null,
  testEventCode: connection?.testEventCode ?? null,
  sendAllOrders: connection?.sendAllOrders ?? false,
  connectedAt: connection?.createdAt ?? null,
})

const checkTestEventCode = (code: string | null | undefined) => {
  if (code && !TEST_EVENT_CODE.test(code)) {
    throw validationException(
      "testEventCode",
      "The test event code holds letters, digits, '-' and '_' only.",
    )
  }
}

/** The connection's Events Manager access token, decrypted. */
export const tiktokAccessTokenOf = async (
  connection: Pick<TiktokEventsConnectionModel, "accessToken">,
): Promise<string> =>
  (
    await encryptUtils.decryptObject(
      encryptedDataSchema.parse(connection.accessToken),
      accessTokenEnvelope,
    )
  ).accessToken

export type TiktokTestEventResult =
  | { ok: true }
  | { ok: false; code: number | null; message: string }

export type ListTiktokEventsResult = {
  data: TiktokConversionEventModel[]
  nextCursor: string | null
}

const encodeCursor = (row: TiktokConversionEventModel): string =>
  `${row.createdAt.toISOString()}_${row.id}`

const decodeCursor = (
  cursor: string | undefined,
): TiktokConversionEventCursor | undefined => {
  if (!cursor) {
    return
  }
  const [time, id] = cursor.split("_")
  const createdAt = new Date(time ?? "")
  if (!(id && NUMERIC_ID.test(id)) || Number.isNaN(createdAt.getTime())) {
    throw validationException("cursor", "Invalid cursor")
  }
  return { createdAt, id }
}

/**
 * The workspace's TikTok Events API connection (pixel + Events Manager access
 * token) and its event history. Every operation needs the platform switch
 * `tiktokOrderEvents`.
 */
export const tiktokEventsService = {
  async getConnection(workspaceId: string) {
    await assertTiktokEventsEnabled()
    return viewOf(await tiktokEventsRepository.findConnection(workspaceId))
  },

  /** Saves the pixel and token (replacing any earlier connection). */
  async connect(input: {
    workspaceId: string
    pixelCode: string
    accessToken: string
    testEventCode?: string | null
    sendAllOrders?: boolean
    userId?: string | null
  }): Promise<TiktokEventsConnectionView> {
    await assertTiktokEventsEnabled()
    const pixelCode = input.pixelCode.trim().toUpperCase()
    if (!PIXEL_CODE.test(pixelCode)) {
      throw validationException(
        "pixelCode",
        "Use the pixel code from TikTok Events Manager (letters and digits).",
      )
    }
    const accessToken = input.accessToken.trim()
    if (accessToken.length < 16) {
      throw validationException(
        "accessToken",
        "Paste the access token generated in the pixel's settings.",
      )
    }
    checkTestEventCode(input.testEventCode)
    const connection = await tiktokEventsRepository.upsertConnection({
      workspaceId: input.workspaceId,
      pixelCode,
      accessToken: await encryptUtils.encryptObject({ accessToken }),
      testEventCode: input.testEventCode?.trim() || null,
      sendAllOrders: input.sendAllOrders ?? false,
      connectedById: input.userId ?? null,
    })
    return viewOf(connection)
  },

  async update(input: {
    workspaceId: string
    testEventCode?: string | null
    sendAllOrders?: boolean
  }): Promise<TiktokEventsConnectionView> {
    await assertTiktokEventsEnabled()
    checkTestEventCode(input.testEventCode)
    const connection = await tiktokEventsRepository.updateConnection(
      input.workspaceId,
      {
        ...(input.testEventCode === undefined
          ? {}
          : { testEventCode: input.testEventCode?.trim() || null }),
        ...(input.sendAllOrders === undefined
          ? {}
          : { sendAllOrders: input.sendAllOrders }),
      },
    )
    if (!connection) {
      throw notFoundException("TikTok Events is not connected")
    }
    return viewOf(connection)
  },

  /** Removes the connection; the event history stays. */
  async disconnect(workspaceId: string): Promise<{ disconnected: boolean }> {
    await assertTiktokEventsEnabled()
    return {
      disconnected: await tiktokEventsRepository.deleteConnection(workspaceId),
    }
  },

  /**
   * Sends one test `Purchase` with the test event code (the one given, or the
   * saved one), so a member can see it in Events Manager → Test events. Never
   * counted as a sale by TikTok.
   */
  async sendTestEvent(input: {
    workspaceId: string
    testEventCode?: string | null
  }): Promise<TiktokTestEventResult> {
    await assertTiktokEventsEnabled()
    const connection = await tiktokEventsRepository.findConnection(
      input.workspaceId,
    )
    if (!connection) {
      throw notFoundException("TikTok Events is not connected")
    }
    const testEventCode =
      input.testEventCode?.trim() || connection.testEventCode
    if (!testEventCode) {
      throw validationException(
        "testEventCode",
        "Copy a test event code from Events Manager → Test events.",
      )
    }
    checkTestEventCode(testEventCode)
    const result = await trackTiktokEvents({
      accessToken: await tiktokAccessTokenOf(connection),
      pixelCode: connection.pixelCode,
      testEventCode,
      events: [
        {
          event: "Purchase",
          event_time: Math.floor(Date.now() / 1000),
          event_id: `test-${Date.now()}`,
          properties: { currency: "USD", value: 1 },
        },
      ],
    })
    return result.ok
      ? { ok: true }
      : { ok: false, code: result.code, message: result.message }
  },

  /** The events sent to TikTok, newest first. */
  async listEvents(input: {
    workspaceId: string
    limit?: number
    cursor?: string
  }): Promise<ListTiktokEventsResult> {
    await assertTiktokEventsEnabled()
    const limit = Math.min(Math.max(input.limit ?? 20, 1), EVENTS_MAX_PER_PAGE)
    const rows = await tiktokEventsRepository.listEvents({
      workspaceId: input.workspaceId,
      limit: limit + 1,
      after: decodeCursor(input.cursor),
    })
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    return {
      data: page,
      nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
    }
  },
}
