import { sql } from "drizzle-orm"
import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import type {
  AdsChangeActorKind,
  AdsChangeRequestState,
  AdsChangeState,
} from "../partials/ads-change"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { workspaceModel } from "./workspace"

/**
 * One call of a write operation (`ads.updateEntityStatus` today), inserted
 * BEFORE anything is sent to a network: a request found `sending` long after
 * its call means the process died between the claim and the answer, and the
 * recovery job reads the objects back (it never sends again). `idempotencyKey`
 * is the caller's; a NULL key never dedupes. `payload` is the validated input,
 * `result` the answer once `done`. Operational data: never copied by templates.
 */
export const adsChangeRequestModel = pgTable(
  "AdsChangeRequest",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    actorKind: text().$type<AdsChangeActorKind>().notNull(),
    actorId: text().notNull(),
    procedure: text().notNull(),
    idempotencyKey: text(),
    fingerprint: text().notNull(),
    state: text().$type<AdsChangeRequestState>().notNull(),
    attempts: integer().default(0).notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    result: jsonb().$type<Record<string, unknown>>(),
    finishedAt: timestamp(timestampConfig),
  },
  (table) => [
    // Leads with workspaceId: also the Workspace cascade lookup.
    uniqueIndex("AdsChangeRequest_scope_key_key").on(
      table.workspaceId,
      table.actorKind,
      table.actorId,
      table.procedure,
      table.idempotencyKey,
    ),
    index("AdsChangeRequest_workspaceId_createdAt_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    // The recovery job's scan: only requests not answered yet.
    index("AdsChangeRequest_open_idx")
      .on(table.state, table.updatedAt)
      .where(sql`${table.state} <> 'done'`),
    // The retention job's scan: answered requests by age.
    index("AdsChangeRequest_finishedAt_idx")
      .on(table.finishedAt)
      .where(sql`${table.finishedAt} IS NOT NULL`),
  ],
)

/**
 * One object's change inside a request (`rowIndex` is the id's position in the
 * request, so the recovery job knows which rows are missing). Object keys are
 * plain text, no foreign key to the inventory: the history outlives the object.
 * `expected` is what the live read showed before sending, `observed` what the
 * read-back showed.
 */
export const adsChangeModel = pgTable(
  "AdsChange",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    requestId: bigintAsString()
      .notNull()
      .references(() => adsChangeRequestModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    rowIndex: integer().notNull(),
    network: text().notNull(),
    adAccountKey: text(),
    level: text().notNull(),
    objectKey: text().notNull(),
    field: text().notNull(),
    expected: text(),
    target: text(),
    observed: text(),
    // The delivery status read back with `observed` (Meta `effective_status`); null where the network does not read it.
    observedEffective: text(),
    // The wait the network asked for (or our own slot): kept so a replay of the request answers exactly what the first call did.
    retryAfterSeconds: integer(),
    state: text().$type<AdsChangeState>().notNull(),
    code: text(),
    effectiveAt: timestamp(timestampConfig),
    vendorTaskId: text(),
    vendorRequestId: text(),
  },
  (table) => [
    uniqueIndex("AdsChange_requestId_rowIndex_key").on(
      table.requestId,
      table.rowIndex,
    ),
    // One object's history, newest first (ids are time-ordered).
    index("AdsChange_workspaceId_object_id_idx").on(
      table.workspaceId,
      table.network,
      table.objectKey,
      table.id,
    ),
    // The workspace's history, newest first.
    index("AdsChange_workspaceId_id_idx").on(table.workspaceId, table.id),
    // The reconciliation's scan: only changes the network accepted and has not finished.
    index("AdsChange_accepted_idx")
      .on(table.updatedAt)
      .where(sql`${table.state} = 'accepted'`),
  ],
)
