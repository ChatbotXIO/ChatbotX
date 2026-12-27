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
import type { AdsChangeActorKind } from "../partials/ads-change"
import type {
  AdsApprovalCategory,
  AdsStagedChangeState,
} from "../partials/ads-staged-change"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { workspaceModel } from "./workspace"

/**
 * A change one person proposed and a different person must confirm
 * (`AdsSettings.approvalRequiredFor`). `payload` is the validated input of the
 * write it stands for (`procedure`), without the preview token (spent when it
 * was staged; `previewBound` is what the token decided). Nothing is sent to a
 * network until an approver takes it; `resultRequestId` then names the
 * `AdsChangeRequest` of the write. Proposer and decider are plain actor
 * identities (a member or a token), no foreign keys: the record outlives them.
 * Operational data: never copied by templates.
 */
export const adsStagedChangeModel = pgTable(
  "AdsStagedChange",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    procedure: text().notNull(),
    category: text().$type<AdsApprovalCategory>().notNull(),
    network: text().notNull(),
    level: text().notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    previewBound: text(),
    fingerprint: text().notNull(),
    proposerKind: text().$type<AdsChangeActorKind>().notNull(),
    proposerId: text().notNull(),
    // The person behind the proposer when known (a member's user id, an MCP client's user): two identities of one person are one proposer.
    proposerPersonId: text(),
    state: text().$type<AdsStagedChangeState>().notNull(),
    deciderKind: text().$type<AdsChangeActorKind>(),
    deciderId: text(),
    decidedAt: timestamp(timestampConfig),
    // How many times an approver took it (a refusal that sent nothing and may be retried puts it back to `pending`): part of the write's idempotency key.
    attempts: integer().default(0).notNull(),
    expiresAt: timestamp(timestampConfig).notNull(),
    resultRequestId: text(),
    resultCode: text(),
    result: jsonb().$type<Record<string, unknown>>(),
  },
  (table) => [
    // The same payload staged twice while one is open is one staged change (also the list and Workspace cascade lookup: leads with workspaceId).
    uniqueIndex("AdsStagedChange_open_fingerprint_key")
      .on(table.workspaceId, table.fingerprint)
      .where(sql`${table.state} IN ('pending', 'approving')`),
    index("AdsStagedChange_workspaceId_id_idx").on(table.workspaceId, table.id),
    // The expiry job's scan.
    index("AdsStagedChange_pending_expiresAt_idx")
      .on(table.expiresAt)
      .where(sql`${table.state} = 'pending'`),
    // The retention sweep's scan: closed changes by age (open ones are not in it).
    index("AdsStagedChange_closed_updatedAt_idx")
      .on(table.updatedAt)
      .where(sql`${table.state} NOT IN ('pending', 'approving')`),
    // The scan for approvals whose write was left half way.
    index("AdsStagedChange_approving_updatedAt_idx")
      .on(table.updatedAt)
      .where(sql`${table.state} = 'approving'`),
  ],
)
