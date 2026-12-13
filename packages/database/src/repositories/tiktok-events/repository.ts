import type { EncryptedData } from "@chatbotx.io/encryption"
import { and, type DatabaseClient, db, desc, eq, lt, or } from "../../client"
import type {
  TiktokConversionStatus,
  TiktokEventPayload,
} from "../../partials/tiktok-events"
import {
  tiktokConversionEventModel,
  tiktokEventsConnectionModel,
} from "../../schema"
import type {
  TiktokConversionEventModel,
  TiktokEventsConnectionModel,
} from "../../types"

export type UpsertTiktokEventsConnectionInput = {
  workspaceId: string
  pixelCode: string
  accessToken: EncryptedData
  testEventCode: string | null
  sendAllOrders: boolean
  connectedById: string | null
}

export type TiktokEventsConnectionPatch = Partial<
  Pick<
    TiktokEventsConnectionModel,
    | "testEventCode"
    | "sendAllOrders"
    | "orderPurchaseEnabled"
    | "tokenRefusedAt"
  >
>

export type InsertTiktokConversionEventInput = {
  workspaceId: string
  orderId: string | null
  contactId: string | null
  eventId: string
  eventName: string
  value: number | null
  currency: string | null
  pixelCode: string
  payload: TiktokEventPayload
}

/** A page cursor of the events list: the last row's time and id. */
export type TiktokConversionEventCursor = { createdAt: Date; id: string }

/** Raw access only: validation, encryption and sending belong to the service. */
export const tiktokEventsRepository = {
  async findConnection(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<TiktokEventsConnectionModel | null> {
    const [row] = await tx
      .select()
      .from(tiktokEventsConnectionModel)
      .where(eq(tiktokEventsConnectionModel.workspaceId, workspaceId))
      .limit(1)
    return row ?? null
  },

  /** Create or replace the workspace's connection (its unique key). */
  async upsertConnection(
    input: UpsertTiktokEventsConnectionInput,
    tx: DatabaseClient = db,
  ): Promise<TiktokEventsConnectionModel> {
    const [row] = await tx
      .insert(tiktokEventsConnectionModel)
      .values(input)
      .onConflictDoUpdate({
        target: tiktokEventsConnectionModel.workspaceId,
        set: {
          pixelCode: input.pixelCode,
          accessToken: input.accessToken,
          testEventCode: input.testEventCode,
          sendAllOrders: input.sendAllOrders,
          connectedById: input.connectedById,
          // A new token starts trusted again.
          tokenRefusedAt: null,
        },
      })
      .returning()
    if (!row) {
      throw new Error("Failed to save the TikTok Events connection")
    }
    return row
  },

  async updateConnection(
    workspaceId: string,
    patch: TiktokEventsConnectionPatch,
    tx: DatabaseClient = db,
  ): Promise<TiktokEventsConnectionModel | null> {
    const [row] = await tx
      .update(tiktokEventsConnectionModel)
      .set(patch)
      .where(eq(tiktokEventsConnectionModel.workspaceId, workspaceId))
      .returning()
    return row ?? null
  },

  async deleteConnection(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .delete(tiktokEventsConnectionModel)
      .where(eq(tiktokEventsConnectionModel.workspaceId, workspaceId))
      .returning({ id: tiktokEventsConnectionModel.id })
    return rows.length > 0
  },

  /** Inserts a `pending` event; `null` when the event id was already recorded. */
  async insertEvent(
    input: InsertTiktokConversionEventInput,
    tx: DatabaseClient = db,
  ): Promise<TiktokConversionEventModel | null> {
    const [row] = await tx
      .insert(tiktokConversionEventModel)
      .values({ ...input, status: "pending" })
      .onConflictDoNothing({
        target: [
          tiktokConversionEventModel.workspaceId,
          tiktokConversionEventModel.eventId,
        ],
      })
      .returning()
    return row ?? null
  },

  async findEvent(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<TiktokConversionEventModel | null> {
    const [row] = await tx
      .select()
      .from(tiktokConversionEventModel)
      .where(
        and(
          eq(tiktokConversionEventModel.id, input.id),
          eq(tiktokConversionEventModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
    return row ?? null
  },

  async findEventByEventId(
    input: { workspaceId: string; eventId: string },
    tx: DatabaseClient = db,
  ): Promise<TiktokConversionEventModel | null> {
    const [row] = await tx
      .select()
      .from(tiktokConversionEventModel)
      .where(
        and(
          eq(tiktokConversionEventModel.workspaceId, input.workspaceId),
          eq(tiktokConversionEventModel.eventId, input.eventId),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /** Records a send outcome; a `sent` row is never moved again. */
  async setEventStatus(
    input: {
      id: string
      workspaceId: string
      status: TiktokConversionStatus
      error?: string | null
      attempts?: number
    },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(tiktokConversionEventModel)
      .set({
        status: input.status,
        error: input.error ?? null,
        ...(input.attempts === undefined ? {} : { attempts: input.attempts }),
        ...(input.status === "sent" ? { sentAt: new Date() } : {}),
      })
      .where(
        and(
          eq(tiktokConversionEventModel.id, input.id),
          eq(tiktokConversionEventModel.workspaceId, input.workspaceId),
          or(
            eq(tiktokConversionEventModel.status, "pending"),
            eq(tiktokConversionEventModel.status, "failed"),
          ),
        ),
      )
  },

  /** One workspace's events, newest first, `limit` per page. */
  async listEvents(
    input: {
      workspaceId: string
      limit: number
      after?: TiktokConversionEventCursor
    },
    tx: DatabaseClient = db,
  ): Promise<TiktokConversionEventModel[]> {
    const { after } = input
    return await tx
      .select()
      .from(tiktokConversionEventModel)
      .where(
        and(
          eq(tiktokConversionEventModel.workspaceId, input.workspaceId),
          after
            ? or(
                lt(tiktokConversionEventModel.createdAt, after.createdAt),
                and(
                  eq(tiktokConversionEventModel.createdAt, after.createdAt),
                  lt(tiktokConversionEventModel.id, after.id),
                ),
              )
            : undefined,
        ),
      )
      .orderBy(
        desc(tiktokConversionEventModel.createdAt),
        desc(tiktokConversionEventModel.id),
      )
      .limit(input.limit)
  },
}
