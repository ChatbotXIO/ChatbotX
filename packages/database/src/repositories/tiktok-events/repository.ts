import type { EncryptedData } from "@chatbotx.io/encryption"
import {
  and,
  asc,
  count,
  type DatabaseClient,
  db,
  desc,
  eq,
  gte,
  inArray,
  lt,
  lte,
  or,
  type SQL,
  sql,
} from "../../client"
import type {
  TiktokConversionStatus,
  TiktokEventPayload,
} from "../../partials/tiktok-events"
import { zonedDateKey } from "../../queries/date-bucket"
import {
  tiktokConversionEventModel,
  tiktokEventsConnectionModel,
} from "../../schema"
import type {
  TiktokConversionEventModel,
  TiktokEventsConnectionModel,
} from "../../types"
import { afterKeyset, type KeysetCursor, publicIdC } from "../keyset"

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

/** The Conversions Events list's filters over TikTok events; an unset filter matches all. */
export type TiktokConversionEventWindow = {
  workspaceId: string
  since: Date
  until: Date
  statuses?: TiktokConversionStatus[]
  /** Only the events of these customers or orders (a resolved search). */
  search?: { contactIds: string[]; orderIds: string[] }
  /** Only order (`order`) or flow (`flowStep`) events. */
  origins?: TiktokConversionEventOrigin[]
}

/** Where a TikTok event came from, read off its event id. */
export type TiktokConversionEventOrigin = "order" | "flowStep"

/** The event ids of each origin (`tiktokOrderEventId`, `tiktokContactEventId`). */
const ORIGIN_EVENT_ID_PREFIX: Record<TiktokConversionEventOrigin, string> = {
  order: "order-purchase-",
  flowStep: "contact-event-",
}

/** The public id of the Conversions Events list: `tt_<id>`. */
const TIKTOK_PUBLIC_ID_PREFIX = "tt_"

const windowFilters = (input: TiktokConversionEventWindow): SQL[] => {
  const event = tiktokConversionEventModel
  const { search, origins } = input
  return [
    eq(event.workspaceId, input.workspaceId),
    gte(event.createdAt, input.since),
    lte(event.createdAt, input.until),
    input.statuses ? inArray(event.status, input.statuses) : undefined,
    search
      ? (or(
          search.contactIds.length > 0
            ? inArray(event.contactId, search.contactIds)
            : undefined,
          search.orderIds.length > 0
            ? inArray(event.orderId, search.orderIds)
            : undefined,
        ) ?? sql`FALSE`)
      : undefined,
    origins
      ? (or(
          ...origins.map(
            (origin) =>
              sql`starts_with(${event.eventId}, ${ORIGIN_EVENT_ID_PREFIX[origin]})`,
          ),
        ) ?? sql`FALSE`)
      : undefined,
  ].filter((filter) => filter !== undefined)
}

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

  /**
   * `pending` events not touched since `olderThan`, oldest first: the ones
   * whose send job may be gone (a lost enqueue, a crashed worker). Served by
   * the partial `(updatedAt) WHERE status = 'pending'` index.
   */
  async listStalePending(
    input: { olderThan: Date; limit: number },
    tx: DatabaseClient = db,
  ): Promise<TiktokConversionEventModel[]> {
    return await tx
      .select()
      .from(tiktokConversionEventModel)
      .where(
        and(
          eq(tiktokConversionEventModel.status, "pending"),
          lt(tiktokConversionEventModel.updatedAt, input.olderThan),
        ),
      )
      .orderBy(asc(tiktokConversionEventModel.updatedAt))
      .limit(input.limit)
  },

  /**
   * Moves a pending event the sweeper looked at to the back of
   * `listStalePending`, so rows that need no work cannot fill every batch.
   */
  async touchPending(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(tiktokConversionEventModel)
      .set({ updatedAt: new Date() })
      .where(
        and(
          eq(tiktokConversionEventModel.id, input.id),
          eq(tiktokConversionEventModel.workspaceId, input.workspaceId),
          eq(tiktokConversionEventModel.status, "pending"),
        ),
      )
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

  /**
   * The Conversions Events list's page of TikTok events after a shared
   * position, newest first by `(createdAt, 'tt_' || id)` in the `C` collation,
   * the order every store of that list pages in.
   */
  async listKeyset(
    input: TiktokConversionEventWindow & {
      after?: KeysetCursor
      limit: number
    },
    tx: DatabaseClient = db,
  ): Promise<TiktokConversionEventModel[]> {
    const event = tiktokConversionEventModel
    const idC = publicIdC(sql`${TIKTOK_PUBLIC_ID_PREFIX} || ${event.id}::text`)
    const filters = [
      ...windowFilters(input),
      input.after
        ? afterKeyset({
            occurredAt: event.createdAt,
            after: input.after,
            idAfter: sql`${idC} < ${input.after.id}::text COLLATE "C"`,
            direction: "newestFirst",
          })
        : undefined,
    ].filter((filter) => filter !== undefined)
    return await tx
      .select()
      .from(event)
      .where(and(...filters))
      .orderBy(desc(event.createdAt), sql`${idC} DESC`)
      .limit(input.limit)
  },

  /** Event counts per workspace-local day and status, for the Conversions Overview. */
  async countByDayAndStatus(
    input: TiktokConversionEventWindow & { timezone: string },
    tx: DatabaseClient = db,
  ): Promise<
    { date: string; status: TiktokConversionStatus; count: number }[]
  > {
    const event = tiktokConversionEventModel
    return await tx
      .select({
        date: zonedDateKey(event.createdAt, input.timezone),
        status: event.status,
        count: count(),
      })
      .from(event)
      .where(and(...windowFilters(input)))
      .groupBy(sql`1`, event.status)
  },
}
