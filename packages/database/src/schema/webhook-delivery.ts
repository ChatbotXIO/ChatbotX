import { createId } from "@chatbotx.io/utils"
import { sql } from "drizzle-orm"
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import { bigintAsString, timestampConfig } from "../partials/shared"
import {
  webhookDeliveryEventTypes,
  webhookDeliveryStatuses,
} from "../partials/webhook"

export const webhookDeliveryStatus = pgEnum(
  "webhookDeliveryStatus",
  webhookDeliveryStatuses.enum,
)
export const webhookDeliveryEventType = pgEnum(
  "webhookDeliveryEventType",
  webhookDeliveryEventTypes.enum,
)

/**
 * One event for one outbound webhook: the outbox row and the 3-day delivery
 * history. A TimescaleDB hypertable by `createdAt` (1-day chunks, compressed
 * after 1 day, whole chunks dropped after 3 days; the policies live in the
 * migration SQL, as for `Message`). It lives in the main database next to
 * `Webhook`, not on a message shard: events are recorded in a short main-database
 * transaction after the message write.
 *
 * No foreign keys (a compressed hypertable cannot take cascades): every lookup
 * carries `(id, createdAt)` and is scoped by `workspaceId` and `webhookId`.
 * `createdAt` is cut to the millisecond (default and inserts) so a JS `Date`
 * round-trips it exactly in job payloads, resend keys and history cursors.
 *
 * `nextAttemptAt` is the time the row is next due: the retry time while
 * `pending`, the lease end while `processing` (a crashed worker's row becomes
 * due again). Sweeper and expiry read it through the partial index.
 */
export const webhookDeliveryModel = pgTable(
  "WebhookDelivery",
  {
    id: bigintAsString()
      .notNull()
      .$defaultFn(() => createId()),
    createdAt: timestamp(timestampConfig)
      .notNull()
      .default(sql`date_trunc('milliseconds', now())`),
    workspaceId: bigintAsString().notNull(),
    webhookId: bigintAsString().notNull(),
    eventType: webhookDeliveryEventType().notNull(),
    // Shared by every endpoint, retry and resend of one event.
    eventId: text().notNull(),
    // The exact envelope that is sent, snapshotted so retries and resends never rebuild it.
    payload: jsonb().notNull(),
    status: webhookDeliveryStatus().notNull().default("pending"),
    attemptCount: integer().notNull().default(0),
    nextAttemptAt: timestamp(timestampConfig).notNull().defaultNow(),
    // Fences every write of the worker that owns the claim.
    claimToken: text(),
    leaseExpiresAt: timestamp(timestampConfig),
    lastResponseStatus: integer(),
    lastError: text(),
    deliveredAt: timestamp(timestampConfig),
  },
  (table) => [
    primaryKey({ columns: [table.id, table.createdAt] }),
    // Dedupe of recording: the same event for the same webhook within retention.
    index("WebhookDelivery_eventId_webhookId_createdAt_idx").on(
      table.eventId,
      table.webhookId,
      table.createdAt,
    ),
    // History, newest first, keyset (createdAt, id).
    index("WebhookDelivery_webhookId_createdAt_id_idx").on(
      table.webhookId,
      table.createdAt.desc().nullsFirst(),
      table.id.desc().nullsFirst(),
    ),
    // Sweeper: only live rows, so the index stays tiny; `id` makes its (nextAttemptAt, id) order and cursor index-ordered.
    index("WebhookDelivery_nextAttemptAt_live_idx")
      .on(table.nextAttemptAt, table.id)
      .where(sql`${table.status} IN ('pending', 'processing')`),
    // Busy drain, probe and drain: one webhook's due rows, oldest due first.
    index("WebhookDelivery_webhookId_nextAttemptAt_live_idx")
      .on(table.webhookId, table.nextAttemptAt, table.id)
      .where(sql`${table.status} IN ('pending', 'processing')`),
    // History filtered by status, newest first, same keyset order.
    index("WebhookDelivery_webhookId_status_createdAt_id_idx").on(
      table.webhookId,
      table.status,
      table.createdAt.desc().nullsFirst(),
      table.id.desc().nullsFirst(),
    ),
    // Expiry: live rows by age, so the zero-match case does not walk the whole live backlog.
    index("WebhookDelivery_createdAt_live_idx")
      .on(table.createdAt)
      .where(sql`${table.status} IN ('pending', 'processing')`),
    // Workspace purge.
    index("WebhookDelivery_workspaceId_createdAt_idx").on(
      table.workspaceId,
      table.createdAt.desc().nullsFirst(),
    ),
  ],
)
