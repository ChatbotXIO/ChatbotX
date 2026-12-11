import { sql } from "drizzle-orm"
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import {
  type AiMediaJobProgress,
  aiMediaJobKinds,
  aiMediaJobStatuses,
} from "../partials/ai-media-job"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { userModel } from "./auth-user"
import { workspaceModel } from "./workspace"

export const aiMediaJobKind = pgEnum("aiMediaJobKind", aiMediaJobKinds)
export const aiMediaJobStatus = pgEnum("aiMediaJobStatus", aiMediaJobStatuses)

/**
 * One AI image, video or carousel being made for a workspace. Shared by every
 * feature that needs one (`origin` names the caller; Posts writes "posts"), so
 * it has no FK to any of them. The result is library files, in `resultFileIds`.
 *
 * `attempt` counts claims and is the fence: a worker writes only while it is
 * the latest claim. `leaseExpiresAt` has the meaning it has on
 * `SocialPostTarget`: for `running` the claim's deadline (renewed on progress),
 * for `queued` the time by which a worker must have claimed it.
 *
 * Template decision: NOT copied by templates. It is a transient job, not a
 * resource a user builds; the files it produced are library files.
 */
export const aiMediaJobModel = pgTable(
  "AiMediaJob",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    createdBy: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    origin: text().notNull(),
    kind: aiMediaJobKind().notNull(),
    status: aiMediaJobStatus().notNull(),
    // No `.default()` on the jsonb columns: drizzle-kit drops a jsonb default
    // from the SQL (see `schema-default-parity.test.ts`), so the repository
    // writes both explicitly.
    progress: jsonb().$type<AiMediaJobProgress>().notNull(),
    input: jsonb().$type<Record<string, unknown>>().notNull(),
    resultFileIds: text().array().notNull().default(sql`ARRAY[]::text[]`),
    // The provider's request id of long-running paid work, stored as soon as
    // the provider accepted it so a lost worker never submits it again.
    providerTaskId: text(),
    attempt: integer().notNull().default(0),
    leaseExpiresAt: timestamp(timestampConfig),
    // When the row last entered `queued` (creation, or a requeue of a lost
    // run), so "queued too long" does not count the time a run already took.
    queuedAt: timestamp(timestampConfig).defaultNow().notNull(),
    errorCode: text(),
    // Who asked and what: a hash (caller, procedure and key or request) the
    // service derives, so the same call within `AI_MEDIA_JOB_REPLAY_WINDOW_MS`
    // returns this job instead of making another.
    idempotencyKey: text(),
  },
  (table) => [
    index("AiMediaJob_workspaceId_status_idx").on(
      table.workspaceId,
      table.status,
    ),
    // The per-kind daily-limit count in `createWithinLimit`.
    index("AiMediaJob_workspaceId_kind_createdAt_idx").on(
      table.workspaceId,
      table.kind,
      table.createdAt,
    ),
    // The sweeper (`findStale`): overdue `queued` and `running` rows by lease,
    // oldest first. Partial: the settled rows, never trimmed, stay out of it.
    index("AiMediaJob_live_leaseExpiresAt_id_idx")
      .on(table.leaseExpiresAt, table.id)
      .where(sql`${table.status} IN ('queued', 'running')`),
    // Plain, not unique: the key repeats once its replay window has passed; the
    // per-workspace advisory lock in `createWithinLimit` serialises the check.
    index("AiMediaJob_workspaceId_idempotencyKey_idx")
      .on(table.workspaceId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    index("AiMediaJob_createdBy_idx")
      .on(table.createdBy)
      .where(sql`${table.createdBy} IS NOT NULL`),
  ],
)
