import { createId } from "@chatbotx.io/utils"
import {
  and,
  type DatabaseClient,
  db,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
} from "../../client"
import type {
  AdsAttentionDispatchOutcome,
  AdsAttentionKind,
  AdsAttentionSummaryReason,
  AdsAttentionTransition,
} from "../../partials"
import {
  adsAttentionAccountModel,
  adsAttentionEventModel,
  adsAttentionWebhookSummaryMemberModel,
  adsAttentionWebhookSummaryModel,
  advertisingAccountModel,
  webhookModel,
} from "../../schema"
import type {
  AdsAttentionEventModel,
  AdsAttentionWebhookSummaryMemberModel,
  AdsAttentionWebhookSummaryModel,
} from "../../types"

/*
 * The webhook side of the attention outbox. Each function that writes takes
 * the caller's transaction; the caller holds the workspace purge fence
 * (`workspaceRepository.lockWorkspaceForChildWrite`) first. Lock order:
 * Workspace (KEY SHARE) -> AdsAttentionEvent row -> AdsAttentionWebhookSummary
 * rows (by webhook id) -> member insert -> WebhookDelivery (the recorder).
 * Nothing here takes the account gate: no item or account row is read.
 */

/** Length of a storm window: individual openings are counted, and summaries cut, per window. */
export const ADS_ATTENTION_WEBHOOK_WINDOW_MINUTES = 5

/** The window start of the current database clock, aligned on the epoch: built per call (tests mock the client). */
const buildCurrentWindowStart = () =>
  sql`date_bin(make_interval(mins => ${ADS_ATTENTION_WEBHOOK_WINDOW_MINUTES}), clock_timestamp(), TIMESTAMPTZ '2000-01-01 00:00:00+00')`

/**
 * Of `webhookIds` (a transition's frozen recipients), the webhooks of the
 * workspace that still exist, are on and are not disabled, by id. A paused
 * webhook is kept: its deliveries wait for the pause.
 */
async function listDeliverableWebhookIds(
  input: { workspaceId: string; webhookIds: readonly string[] },
  tx: DatabaseClient = db,
): Promise<string[]> {
  if (input.webhookIds.length === 0) {
    return []
  }
  const rows = await tx
    .select({ id: webhookModel.id })
    .from(webhookModel)
    .where(
      and(
        eq(webhookModel.workspaceId, input.workspaceId),
        inArray(webhookModel.id, [...input.webhookIds]),
        eq(webhookModel.active, true),
        isNull(webhookModel.disabledAt),
      ),
    )
    .orderBy(webhookModel.id)
  return rows.map((row) => row.id)
}

/**
 * Which of `accounts` the workspace knows: an ad account of its inventory
 * (any lifecycle) or one attention keeps state for. At most 500 pairs (the
 * condition's bound), one statement on the two unique indexes.
 */
async function listKnownAccounts(
  input: {
    workspaceId: string
    accounts: readonly {
      network: AdsAttentionEventModel["network"]
      adAccountKey: string
    }[]
  },
  tx: DatabaseClient = db,
): Promise<
  { network: AdsAttentionEventModel["network"]; adAccountKey: string }[]
> {
  if (input.accounts.length === 0) {
    return []
  }
  const result = await tx.execute<{
    network: AdsAttentionEventModel["network"]
    adAccountKey: string
  }>(sql`
    SELECT candidate."network", candidate."adAccountKey"
    FROM unnest(
      ARRAY[${sql.join(
        input.accounts.map((account) => sql`${account.network}`),
        sql`, `,
      )}]::"advertisingNetwork"[],
      ARRAY[${sql.join(
        input.accounts.map((account) => sql`${account.adAccountKey}`),
        sql`, `,
      )}]::text[]
    ) AS candidate("network", "adAccountKey")
    WHERE EXISTS (
      SELECT 1 FROM ${advertisingAccountModel} AS account
      WHERE account."workspaceId" = ${input.workspaceId}::bigint
        AND account."network" = candidate."network"
        AND account."accountKey" = candidate."adAccountKey"
    )
    OR EXISTS (
      SELECT 1 FROM ${adsAttentionAccountModel} AS attention
      WHERE attention."workspaceId" = ${input.workspaceId}::bigint
        AND attention."network" = candidate."network"
        AND attention."adAccountKey" = candidate."adAccountKey"
    )
  `)
  return result.rows
}

/**
 * Up to `limit` workspaces with an undispatched outbox row that is due,
 * strictly after `afterWorkspaceId` in id order: a loose scan of the
 * per-workspace due index (one index probe per workspace with undispatched
 * rows), so a workspace with a large backlog costs one probe, not its rows.
 */
async function listDueWorkspaces(
  input: { afterWorkspaceId: string | null; limit: number },
  tx: DatabaseClient = db,
): Promise<string[]> {
  const start = input.afterWorkspaceId ?? "0"
  const result = await tx.execute<{ workspaceId: string }>(sql`
    WITH RECURSIVE "pending" AS (
      (
        SELECT "workspaceId" FROM ${adsAttentionEventModel}
        WHERE "dispatchedAt" IS NULL AND "workspaceId" > ${start}::bigint
        ORDER BY "workspaceId"
        LIMIT 1
      )
      UNION ALL
      SELECT (
        SELECT next."workspaceId" FROM ${adsAttentionEventModel} AS next
        WHERE next."dispatchedAt" IS NULL AND next."workspaceId" > "pending"."workspaceId"
        ORDER BY next."workspaceId"
        LIMIT 1
      )
      FROM "pending"
      WHERE "pending"."workspaceId" IS NOT NULL
    )
    SELECT "pending"."workspaceId"::text AS "workspaceId" FROM "pending"
    WHERE "pending"."workspaceId" IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM ${adsAttentionEventModel} AS due
        WHERE due."workspaceId" = "pending"."workspaceId"
          AND due."dispatchedAt" IS NULL
          AND due."nextAttemptAt" <= now()
      )
    LIMIT ${input.limit}
  `)
  return result.rows.map((row) => row.workspaceId)
}

/**
 * Locks the workspace's oldest due undispatched outbox row for the rest of
 * `tx` (the lock is the lease: a crash rolls everything back), skipping rows
 * another transaction holds; `null` when none is due.
 */
async function lockNextDueEvent(
  workspaceId: string,
  tx: DatabaseClient,
): Promise<AdsAttentionEventModel | null> {
  const [event] = await tx
    .select()
    .from(adsAttentionEventModel)
    .where(
      and(
        eq(adsAttentionEventModel.workspaceId, workspaceId),
        isNull(adsAttentionEventModel.dispatchedAt),
        sql`${adsAttentionEventModel.nextAttemptAt} <= now()`,
      ),
    )
    .orderBy(adsAttentionEventModel.nextAttemptAt, adsAttentionEventModel.id)
    .limit(1)
    .for("update", { skipLocked: true })
  return event ?? null
}

/** When the episode's opening is still undispatched, its due time (a resolution waits for it); else null. */
async function findUndispatchedOpening(
  episodeId: string,
  tx: DatabaseClient,
): Promise<Date | null> {
  const [opening] = await tx
    .select({ nextAttemptAt: adsAttentionEventModel.nextAttemptAt })
    .from(adsAttentionEventModel)
    .where(
      and(
        eq(adsAttentionEventModel.episodeId, episodeId),
        eq(adsAttentionEventModel.transition, "opened"),
        isNull(adsAttentionEventModel.dispatchedAt),
      ),
    )
    .limit(1)
  return opening?.nextAttemptAt ?? null
}

/** Marks a locked row handed off. */
async function markDispatched(
  input: { id: string; outcome: AdsAttentionDispatchOutcome },
  tx: DatabaseClient,
): Promise<void> {
  await tx
    .update(adsAttentionEventModel)
    .set({ dispatchedAt: sql`now()`, dispatchOutcome: input.outcome })
    .where(
      and(
        eq(adsAttentionEventModel.id, input.id),
        isNull(adsAttentionEventModel.dispatchedAt),
      ),
    )
}

/**
 * Pushes an undispatched row back by `delayMs` (database clock). A failure
 * (`errorCode` set) spends an attempt and keeps the code; a wait (a
 * resolution behind its opening, a frozen workspace) does not.
 */
async function deferEvent(
  input: { id: string; delayMs: number; errorCode: string | null },
  tx: DatabaseClient = db,
): Promise<void> {
  await tx
    .update(adsAttentionEventModel)
    .set({
      nextAttemptAt: sql`now() + make_interval(secs => ${input.delayMs / 1000})`,
      ...(input.errorCode === null
        ? {}
        : {
            attempts: sql`${adsAttentionEventModel.attempts} + 1`,
            lastErrorCode: input.errorCode,
          }),
    })
    .where(
      and(
        eq(adsAttentionEventModel.id, input.id),
        isNull(adsAttentionEventModel.dispatchedAt),
      ),
    )
}

/**
 * Pushes up to `limit` of the workspace's due undispatched rows back by
 * `delayMs` without spending an attempt (a frozen workspace keeps its backlog
 * and is looked at again later). Rows another transaction holds are skipped.
 */
async function deferWorkspaceEvents(
  input: { workspaceId: string; delayMs: number; limit: number },
  tx: DatabaseClient = db,
): Promise<number> {
  const result = await tx.execute<Record<string, unknown>>(sql`
    UPDATE ${adsAttentionEventModel}
    SET "nextAttemptAt" = now() + make_interval(secs => ${input.delayMs / 1000})
    WHERE "id" IN (
      SELECT "id" FROM ${adsAttentionEventModel}
      WHERE "workspaceId" = ${input.workspaceId}
        AND "dispatchedAt" IS NULL
        AND "nextAttemptAt" <= now()
      ORDER BY "nextAttemptAt", "id"
      LIMIT ${input.limit}
      FOR UPDATE SKIP LOCKED
    )
  `)
  return result.rowCount ?? 0
}

export type AdsAttentionWindowKey = {
  workspaceId: string
  webhookId: string
  network: AdsAttentionEventModel["network"]
  adAccountKey: string
}

export type LockedAdsAttentionWindow = {
  id: string
  individualCount: number
  isSealed: boolean
}

/**
 * Creates (or finds) the webhook and account's window for the current
 * database clock and locks it until `tx` ends. A sealed window (the seal won
 * the race at the window's end) is returned locked but `isSealed`: the caller
 * must not add to it.
 */
async function lockCurrentWindow(
  key: AdsAttentionWindowKey,
  tx: DatabaseClient,
): Promise<LockedAdsAttentionWindow> {
  const windowStart = buildCurrentWindowStart()
  const result = await tx.execute<{
    id: string
    individualCount: number
    isSealed: boolean
  }>(sql`
    INSERT INTO ${adsAttentionWebhookSummaryModel} (
      "id", "workspaceId", "webhookId", "network", "adAccountKey", "windowStart", "windowEnd"
    )
    VALUES (
      ${createId()}::bigint, ${key.workspaceId}::bigint, ${key.webhookId}::bigint,
      ${key.network}::"advertisingNetwork", ${key.adAccountKey}, ${windowStart},
      ${windowStart} + make_interval(mins => ${ADS_ATTENTION_WEBHOOK_WINDOW_MINUTES})
    )
    ON CONFLICT ("webhookId", "network", "adAccountKey", "windowStart")
    DO UPDATE SET "updatedAt" = now()
    RETURNING "id"::text AS "id", "individualCount", "sealedAt" IS NOT NULL AS "isSealed"
  `)
  const [window] = result.rows
  if (!window) {
    throw new Error("The attention webhook window upsert returned no row")
  }
  return window
}

/** Counts one individual opening in a locked, unsealed window. */
async function countIndividualOpening(
  windowId: string,
  tx: DatabaseClient,
): Promise<void> {
  await tx
    .update(adsAttentionWebhookSummaryModel)
    .set({
      individualCount: sql`${adsAttentionWebhookSummaryModel.individualCount} + 1`,
    })
    .where(
      and(
        eq(adsAttentionWebhookSummaryModel.id, windowId),
        isNull(adsAttentionWebhookSummaryModel.sealedAt),
      ),
    )
}

export type AdsAttentionSummaryMemberWrite = {
  workspaceId: string
  webhookId: string
  summaryId: string
  eventId: string
  episodeId: string
  transition: AdsAttentionTransition
  kind: AdsAttentionKind
  reason: AdsAttentionSummaryReason
  parentEpisodeId: string | null
  payload: unknown
}

/** `counts` key of a member: what the summary payload groups by. */
export const buildSummaryCountKey = (input: {
  kind: AdsAttentionKind
  transition: AdsAttentionTransition
  reason: AdsAttentionSummaryReason
}): string => `${input.kind}:${input.transition}:${input.reason}`

/**
 * Adds one member to a locked, unsealed window and its counts. The member's
 * unique key (webhook, episode, transition) rejects a second copy: the outbox
 * row is handed off once, so a violation is a bug and fails the transaction.
 */
async function addSummaryMember(
  member: AdsAttentionSummaryMemberWrite,
  tx: DatabaseClient,
): Promise<void> {
  const countKey = buildSummaryCountKey(member)
  await tx.insert(adsAttentionWebhookSummaryMemberModel).values({
    workspaceId: member.workspaceId,
    webhookId: member.webhookId,
    summaryId: member.summaryId,
    eventId: member.eventId,
    episodeId: member.episodeId,
    transition: member.transition,
    kind: member.kind,
    reason: member.reason,
    parentEpisodeId: member.parentEpisodeId,
    payload: member.payload,
  })
  await tx
    .update(adsAttentionWebhookSummaryModel)
    .set({
      memberCount: sql`${adsAttentionWebhookSummaryModel.memberCount} + 1`,
      counts: sql`${adsAttentionWebhookSummaryModel.counts} || jsonb_build_object(${countKey}::text, COALESCE((${adsAttentionWebhookSummaryModel.counts} ->> ${countKey}::text)::int, 0) + 1)`,
      updatedAt: sql`now()`,
    })
    .where(eq(adsAttentionWebhookSummaryModel.id, member.summaryId))
}

/** Webhooks (among `webhookIds`) whose summary holds the episode's opening: their resolution follows it into a summary. */
async function listSummarizedOpenings(
  input: { episodeId: string; webhookIds: string[] },
  tx: DatabaseClient,
): Promise<Set<string>> {
  if (input.webhookIds.length === 0) {
    return new Set()
  }
  const rows = await tx
    .select({ webhookId: adsAttentionWebhookSummaryMemberModel.webhookId })
    .from(adsAttentionWebhookSummaryMemberModel)
    .where(
      and(
        sql`${adsAttentionWebhookSummaryMemberModel.webhookId} = ANY(${sql`ARRAY[${sql.join(
          input.webhookIds.map((id) => sql`${id}`),
          sql`, `,
        )}]::bigint[]`})`,
        eq(adsAttentionWebhookSummaryMemberModel.episodeId, input.episodeId),
        eq(adsAttentionWebhookSummaryMemberModel.transition, "opened"),
      ),
    )
  return new Set(rows.map((row) => row.webhookId))
}

/** Where a scan of the windows to seal continues: strictly after this window. */
export type AdsAttentionWindowCursor = { windowEnd: Date; id: string }

/**
 * Up to `limit` windows past their end and not sealed, oldest first and
 * strictly after `after` (keyset on the unsealed index): a read; each is
 * locked by `lockWindowToSeal`.
 */
async function listWindowsToSeal(
  input: { after: AdsAttentionWindowCursor | null; limit: number },
  tx: DatabaseClient = db,
): Promise<
  Pick<AdsAttentionWebhookSummaryModel, "id" | "workspaceId" | "windowEnd">[]
> {
  return await tx
    .select({
      id: adsAttentionWebhookSummaryModel.id,
      workspaceId: adsAttentionWebhookSummaryModel.workspaceId,
      windowEnd: adsAttentionWebhookSummaryModel.windowEnd,
    })
    .from(adsAttentionWebhookSummaryModel)
    .where(
      and(
        isNull(adsAttentionWebhookSummaryModel.sealedAt),
        sql`${adsAttentionWebhookSummaryModel.windowEnd} <= now()`,
        input.after === null
          ? undefined
          : sql`(${adsAttentionWebhookSummaryModel.windowEnd}, ${adsAttentionWebhookSummaryModel.id}) > (${input.after.windowEnd}::timestamptz, ${input.after.id}::bigint)`,
      ),
    )
    .orderBy(
      adsAttentionWebhookSummaryModel.windowEnd,
      adsAttentionWebhookSummaryModel.id,
    )
    .limit(input.limit)
}

/** Locks one ended, unsealed window for sealing (skipping a held one); `null` when gone, sealed or held. */
async function lockWindowToSeal(
  id: string,
  tx: DatabaseClient,
): Promise<AdsAttentionWebhookSummaryModel | null> {
  const [window] = await tx
    .select()
    .from(adsAttentionWebhookSummaryModel)
    .where(
      and(
        eq(adsAttentionWebhookSummaryModel.id, id),
        isNull(adsAttentionWebhookSummaryModel.sealedAt),
        sql`${adsAttentionWebhookSummaryModel.windowEnd} <= now()`,
      ),
    )
    .for("update", { skipLocked: true })
  return window ?? null
}

/** The first `limit` member event ids of a summary (its sample), from the summary index. */
async function listSampleMemberEvents(
  input: { summaryId: string; limit: number },
  tx: DatabaseClient,
): Promise<
  Pick<AdsAttentionWebhookSummaryMemberModel, "eventId" | "transition">[]
> {
  return await tx
    .select({
      eventId: adsAttentionWebhookSummaryMemberModel.eventId,
      transition: adsAttentionWebhookSummaryMemberModel.transition,
    })
    .from(adsAttentionWebhookSummaryMemberModel)
    .where(eq(adsAttentionWebhookSummaryMemberModel.summaryId, input.summaryId))
    .orderBy(adsAttentionWebhookSummaryMemberModel.id)
    .limit(input.limit)
}

/** Seals a locked window with its immutable payload. */
async function sealWindow(
  input: { id: string; payload: unknown },
  tx: DatabaseClient,
): Promise<void> {
  await tx
    .update(adsAttentionWebhookSummaryModel)
    .set({
      sealedAt: sql`now()`,
      payload: input.payload,
      updatedAt: sql`now()`,
    })
    .where(eq(adsAttentionWebhookSummaryModel.id, input.id))
}

/** Deletes a locked window that has no member (nothing to send). */
async function deleteEmptyWindow(
  id: string,
  tx: DatabaseClient,
): Promise<void> {
  await tx
    .delete(adsAttentionWebhookSummaryModel)
    .where(
      and(
        eq(adsAttentionWebhookSummaryModel.id, id),
        eq(adsAttentionWebhookSummaryModel.memberCount, 0),
      ),
    )
}

/** One summary of a webhook in a workspace, `null` when it is not theirs or gone. */
async function findSummary(
  input: { workspaceId: string; webhookId: string; summaryId: string },
  tx: DatabaseClient = db,
): Promise<Pick<
  AdsAttentionWebhookSummaryModel,
  "id" | "memberCount" | "sealedAt"
> | null> {
  const [summary] = await tx
    .select({
      id: adsAttentionWebhookSummaryModel.id,
      memberCount: adsAttentionWebhookSummaryModel.memberCount,
      sealedAt: adsAttentionWebhookSummaryModel.sealedAt,
    })
    .from(adsAttentionWebhookSummaryModel)
    .where(
      and(
        eq(adsAttentionWebhookSummaryModel.id, input.summaryId),
        eq(adsAttentionWebhookSummaryModel.workspaceId, input.workspaceId),
        eq(adsAttentionWebhookSummaryModel.webhookId, input.webhookId),
      ),
    )
  return summary ?? null
}

/** A page of a summary's members in id order, strictly after `afterId`. */
async function listSummaryMembers(
  input: { summaryId: string; afterId: string | null; limit: number },
  tx: DatabaseClient = db,
): Promise<
  Pick<
    AdsAttentionWebhookSummaryMemberModel,
    "id" | "reason" | "parentEpisodeId" | "payload"
  >[]
> {
  return await tx
    .select({
      id: adsAttentionWebhookSummaryMemberModel.id,
      reason: adsAttentionWebhookSummaryMemberModel.reason,
      parentEpisodeId: adsAttentionWebhookSummaryMemberModel.parentEpisodeId,
      payload: adsAttentionWebhookSummaryMemberModel.payload,
    })
    .from(adsAttentionWebhookSummaryMemberModel)
    .where(
      and(
        eq(adsAttentionWebhookSummaryMemberModel.summaryId, input.summaryId),
        input.afterId === null
          ? undefined
          : sql`${adsAttentionWebhookSummaryMemberModel.id} > ${input.afterId}::bigint`,
      ),
    )
    .orderBy(adsAttentionWebhookSummaryMemberModel.id)
    .limit(input.limit)
}

/**
 * Retention: deletes up to `memberLimit` members of the oldest summary sealed
 * before `cutoff` (an unsealed one is never deleted, however old), then the summary once it has none left.
 * Returns the rows deleted (0 when nothing is past the cutoff).
 */
async function deleteSummaryBatchBefore(
  input: { cutoff: Date; memberLimit: number },
  tx: DatabaseClient = db,
): Promise<number> {
  return await tx.transaction(async (inner) => {
    const [summary] = await inner
      .select({ id: adsAttentionWebhookSummaryModel.id })
      .from(adsAttentionWebhookSummaryModel)
      .where(
        and(
          isNotNull(adsAttentionWebhookSummaryModel.sealedAt),
          sql`${adsAttentionWebhookSummaryModel.sealedAt} < ${input.cutoff}`,
        ),
      )
      .orderBy(
        adsAttentionWebhookSummaryModel.sealedAt,
        adsAttentionWebhookSummaryModel.id,
      )
      .limit(1)
      .for("update", { skipLocked: true })
    if (!summary) {
      return 0
    }
    const members = await inner.execute<Record<string, unknown>>(sql`
      DELETE FROM ${adsAttentionWebhookSummaryMemberModel}
      WHERE "id" IN (
        SELECT "id" FROM ${adsAttentionWebhookSummaryMemberModel}
        WHERE "summaryId" = ${summary.id}::bigint
        ORDER BY "id"
        LIMIT ${input.memberLimit}
      )
    `)
    const deletedMembers = members.rowCount ?? 0
    if (deletedMembers === input.memberLimit) {
      return deletedMembers
    }
    await inner
      .delete(adsAttentionWebhookSummaryModel)
      .where(eq(adsAttentionWebhookSummaryModel.id, summary.id))
    return deletedMembers + 1
  })
}

export const adsAttentionWebhookRepository = {
  listDeliverableWebhookIds,
  listKnownAccounts,
  listDueWorkspaces,
  lockNextDueEvent,
  findUndispatchedOpening,
  markDispatched,
  deferEvent,
  deferWorkspaceEvents,
  lockCurrentWindow,
  countIndividualOpening,
  addSummaryMember,
  listSummarizedOpenings,
  listWindowsToSeal,
  lockWindowToSeal,
  listSampleMemberEvents,
  sealWindow,
  deleteEmptyWindow,
  findSummary,
  listSummaryMembers,
  deleteSummaryBatchBefore,
}
