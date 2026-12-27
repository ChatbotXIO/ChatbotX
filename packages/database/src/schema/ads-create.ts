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
  AdsBudgetKind,
  AdsCreateOwnership,
  AdsCreateRequestState,
  AdsCreateResource,
  AdsCreateStepState,
  AdsSpendCommitmentSource,
  AdsSpendCommitmentState,
} from "../partials/ads-create"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { workspaceModel } from "./workspace"

const workspaceColumn = () =>
  bigintAsString()
    .notNull()
    .references(() => workspaceModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    })

/**
 * One multi-step create (Stage 5 PR 1a), claimed with its steps in ONE commit
 * before anything is sent: the claim is also the outbox (`dispatchedAt` null =
 * not yet handed to the `adsCreate` queue; the sweep hands it over). A worker
 * owns the request through `leaseToken` / `leaseUntil`; every write of a run is
 * fenced by them. The key is mandatory: the same caller, kind and key find the
 * same request. Operational data: never copied by templates.
 */
export const adsCreateRequestModel = pgTable(
  "AdsCreateRequest",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    kind: text().notNull(),
    actorKind: text().notNull(),
    actorId: text().notNull(),
    idempotencyKey: text().notNull(),
    fingerprint: text().notNull(),
    network: text().notNull(),
    adAccountKey: text().notNull(),
    // The authorization the request was made with, re-checked on every lease.
    connectionKind: text().notNull(),
    connectionId: text().notNull(),
    state: text().$type<AdsCreateRequestState>().notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    result: jsonb().$type<Record<string, unknown>>(),
    dispatchCount: integer().default(0).notNull(),
    dispatchedAt: timestamp(timestampConfig),
    nextRunAt: timestamp(timestampConfig).defaultNow().notNull(),
    leaseToken: text(),
    leaseUntil: timestamp(timestampConfig),
    // Polling stops after the horizon: the request then waits for a person.
    pollingStartedAt: timestamp(timestampConfig),
    pollCount: integer().default(0).notNull(),
    finishedAt: timestamp(timestampConfig),
  },
  (table) => [
    uniqueIndex("AdsCreateRequest_scope_key_key").on(
      table.workspaceId,
      table.actorKind,
      table.actorId,
      table.kind,
      table.idempotencyKey,
    ),
    index("AdsCreateRequest_workspaceId_createdAt_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
    // The sweep: requests a worker may take.
    index("AdsCreateRequest_due_idx")
      .on(table.nextRunAt, table.id)
      .where(sql`${table.state} IN ('queued', 'running')`),
    // Retention: answered requests by age.
    index("AdsCreateRequest_finishedAt_idx")
      .on(table.finishedAt)
      .where(sql`${table.finishedAt} IS NOT NULL`),
  ],
)

/**
 * One vendor object of a request. The row is inserted with the request (before
 * any send) and carries the marker the vendor name gets: the recovery job finds
 * a lost answer by it and never re-sends after silence. `ownership` says whether
 * cleanup may delete what the step holds; `resources` lists every resource a
 * one-step atomic create made.
 */
export const adsCreateStepModel = pgTable(
  "AdsCreateStep",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    requestId: bigintAsString()
      .notNull()
      .references(() => adsCreateRequestModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    stepIndex: integer().notNull(),
    parentStepIndex: integer(),
    kind: text().notNull(),
    // The seller's name for the object, without the marker.
    name: text().notNull(),
    attempt: integer().default(1).notNull(),
    state: text().$type<AdsCreateStepState>().notNull(),
    ownership: text().$type<AdsCreateOwnership>().notNull(),
    vendorObjectId: text(),
    resources: jsonb()
      .$type<AdsCreateResource[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    code: text(),
    emptyReads: integer().default(0).notNull(),
    firstSentAt: timestamp(timestampConfig),
    lastReadAt: timestamp(timestampConfig),
  },
  (table) => [
    uniqueIndex("AdsCreateStep_requestId_stepIndex_key").on(
      table.requestId,
      table.stepIndex,
    ),
    index("AdsCreateStep_workspaceId_idx").on(table.workspaceId),
  ],
)

/**
 * A money commitment of ChatbotX on one budget resource (Stage 5 rule 6): a
 * create reserves it, turning the object on converts the reservation (it never
 * charges twice), and an activation of an existing object writes its own. The
 * rolling 24-hour total counts each (account, resource) once. `resourceKey`
 * names the BUDGET resource (`campaign:<id>`, `adSet:<id>`, or `budget:<id>`
 * for a Google budget shared by several campaigns).
 */
export const adsSpendCommitmentModel = pgTable(
  "AdsSpendCommitment",
  {
    ...sharedColumns,
    workspaceId: workspaceColumn(),
    network: text().notNull(),
    adAccountKey: text().notNull(),
    resourceKey: text().notNull(),
    // Set on a create's reservation: the step's vendor id replaces `pending:...` in `resourceKey` once the step holds an object.
    budgetKind: text().$type<AdsBudgetKind>(),
    currency: text().notNull(),
    // Daily-equivalent amount in the currency's smallest unit.
    dailyMinor: bigintAsString().notNull(),
    source: text().$type<AdsSpendCommitmentSource>().notNull(),
    state: text().$type<AdsSpendCommitmentState>().notNull(),
    requestId: bigintAsString().references(() => adsCreateRequestModel.id, {
      onDelete: "cascade",
      onUpdate: "cascade",
    }),
    stepIndex: integer(),
    committedAt: timestamp(timestampConfig).defaultNow().notNull(),
    releasedAt: timestamp(timestampConfig),
  },
  (table) => [
    uniqueIndex("AdsSpendCommitment_resource_source_key").on(
      table.workspaceId,
      table.network,
      table.adAccountKey,
      table.resourceKey,
      table.source,
    ),
    // The rolling window of one currency.
    index("AdsSpendCommitment_window_idx")
      .on(table.workspaceId, table.currency, table.committedAt)
      .where(sql`${table.state} <> 'released'`),
    index("AdsSpendCommitment_requestId_idx").on(table.requestId),
  ],
)
