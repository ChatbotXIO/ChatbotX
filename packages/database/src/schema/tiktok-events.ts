import type { EncryptedData } from "@chatbotx.io/encryption"
import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import {
  type TiktokConversionStatus,
  type TiktokEventPayload,
  tiktokConversionStatusValues,
} from "../partials/tiktok-events"
import { userModel } from "./auth-user"
import { contactModel } from "./contact"
import { orderModel } from "./order"
import { workspaceModel } from "./workspace"

/**
 * A workspace's TikTok Events API connection: the pixel its sales are reported
 * to and the Events Manager access token, pasted by a member. One row per
 * workspace. Separate from `IntegrationTiktok` because a messaging login token cannot call
 * the Events API.
 */
export const tiktokEventsConnectionModel = pgTable(
  "TiktokEventsConnection",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    pixelCode: text().notNull(),
    // `{ accessToken }` encrypted with `encryptUtils.encryptObject`.
    accessToken: jsonb().$type<EncryptedData>().notNull(),
    // Events Manager → Test events: while set, every event is a test event.
    testEventCode: text(),
    // Off: paid Inbox orders are not reported (flow and trigger events still are).
    orderPurchaseEnabled: boolean().notNull().default(true),
    // Off: only orders from a TikTok conversation are reported.
    sendAllOrders: boolean().notNull().default(false),
    // When TikTok last refused the token (revoked or no access to the pixel):
    // the connection needs a new token. Cleared by a new token or a send TikTok
    // accepts.
    tokenRefusedAt: timestamp(timestampConfig),
    connectedById: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
  },
  (table) => [
    uniqueIndex("TiktokEventsConnection_workspaceId_key").on(table.workspaceId),
    index("TiktokEventsConnection_connectedById_idx")
      .on(table.connectedById)
      .where(sql`${table.connectedById} IS NOT NULL`),
  ],
)

/**
 * The events sent to TikTok's Events API, one row per event id: the
 * `(workspaceId, eventId)` key makes an order's `Purchase` a single row
 * however often it is asked for. Written `pending` before the send job is
 * queued; the job moves it to `sent` / `failed` / `skipped`.
 */
export const tiktokConversionEventModel = pgTable(
  "TiktokConversionEvent",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    // SET NULL: deleting the order or the contact keeps the history.
    orderId: bigintAsString().references(() => orderModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    contactId: bigintAsString().references(() => contactModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    eventId: text().notNull(),
    eventName: text().notNull(),
    value: numeric({ mode: "number" }),
    currency: text(),
    // The pixel the event went to, kept so history stays true after a change.
    pixelCode: text().notNull(),
    payload: jsonb().$type<TiktokEventPayload>().notNull(),
    status: text().$type<TiktokConversionStatus>().notNull().default("pending"),
    error: text(),
    attempts: integer().notNull().default(0),
    sentAt: timestamp(timestampConfig),
  },
  (table) => [
    uniqueIndex("TiktokConversionEvent_workspaceId_eventId_key").on(
      table.workspaceId,
      table.eventId,
    ),
    // The events list: one workspace, newest first.
    index("TiktokConversionEvent_workspaceId_createdAt_id_idx").on(
      table.workspaceId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    // The stranded-send sweeper: pending rows, oldest touch first.
    index("TiktokConversionEvent_pending_updatedAt_idx")
      .on(table.updatedAt)
      .where(sql`${table.status} = 'pending'`),
    index("TiktokConversionEvent_orderId_idx")
      .on(table.orderId)
      .where(sql`${table.orderId} IS NOT NULL`),
    index("TiktokConversionEvent_contactId_idx")
      .on(table.contactId)
      .where(sql`${table.contactId} IS NOT NULL`),
    check(
      "TiktokConversionEvent_status_check",
      sql`${table.status} IN (${sql.join(
        tiktokConversionStatusValues.map((status) => sql`${status}`),
        sql`, `,
      )})`,
    ),
  ],
)
