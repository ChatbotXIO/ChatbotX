import {
  and,
  asc,
  type DatabaseClient,
  db,
  eq,
  gt,
  inArray,
  type SQL,
  sql,
} from "../../client"
import type {
  AdsAttributionState,
  AdsOutcomeType,
  AdsPhoneCountMode,
  ContactActivityAdProvider,
} from "../../partials"
import { advertisingAttributionFactModel, workspaceModel } from "../../schema"
import type { AdvertisingAttributionFactModel } from "../../types"

/** The attribution version the conversation and phone facts are written with. */
export const LAST_TOUCH_7D_VERSION = "last_touch_7d_v1"

/** Everything a fact stores except the revision and compute time, which the upsert owns. */
export type AttributionFactPayload = Pick<
  AdvertisingAttributionFactModel,
  | "workspaceId"
  | "outcomeType"
  | "outcomeKey"
  | "outcomeOccurredAt"
  | "contactId"
  | "contactInboxId"
  | "inboxId"
  | "channel"
  | "state"
  | "network"
  | "adKey"
  | "campaignId"
  | "referralEventId"
  | "touchAt"
>

/** What a time report reads: a workspace's facts in `[starts[0], to)` cut into the buckets that begin at `starts`. */
export type TimeReportScope = {
  workspaceId: string
  /** Ascending bucket starts; the first is also the lower bound of the read. */
  starts: Date[]
  to: Date
  /** Also count distinct phones over the whole range, separately from the buckets. */
  withTotals: boolean
  network?: ContactActivityAdProvider
  channel?: string
  inboxIds?: string[]
}

/** One group of conversation facts. `bucket` is the 1-based position in `starts`. */
export type ConversationCountRow = {
  bucket: number
  state: Extract<AdsAttributionState, "attributed" | "organic">
  network: ContactActivityAdProvider | null
  count: number
}

/** One group of phone facts. `bucket` as in {@link ConversationCountRow}; null is the distinct count of the whole range. */
export type PhoneCountRow = { bucket: number | null; count: number }

/** `ARRAY` literal of instants; ISO text only, bound as one parameter. */
const instantArray = (dates: Date[]): SQL =>
  sql`${`{${dates.map((date) => date.toISOString()).join(",")}}`}::timestamptz[]`

/** The rows every report scan reads: one workspace, one outcome type, still counting, in range and filters. */
const reportRowsWhere = (
  scope: TimeReportScope,
  outcomeType: AdsOutcomeType,
  extra: SQL,
): SQL => {
  const first = scope.starts[0]
  if (!first) {
    throw new Error("A time report needs at least one bucket")
  }
  return sql`f."workspaceId" = ${scope.workspaceId}::bigint
    AND f."attributionVersion" = ${LAST_TOUCH_7D_VERSION}
    AND f."outcomeType" = ${outcomeType}::"adsOutcomeType"
    AND f."outcomeOccurredAt" >= ${first.toISOString()}::timestamptz
    AND f."outcomeOccurredAt" < ${scope.to.toISOString()}::timestamptz
    AND ${extra}
    ${scope.network ? sql`AND f."network" = ${scope.network}` : sql``}
    ${scope.channel ? sql`AND f."channel" = ${scope.channel}` : sql``}
    ${
      scope.inboxIds
        ? sql`AND f."inboxId" = ANY(${`{${scope.inboxIds.join(",")}}`}::bigint[])`
        : sql``
    }`
}

/**
 * The conversation count of {@link advertisingAttributionFactRepository.countConversationsByBucket}:
 * one row per bucket, state and network. A plain `GROUP BY`, because the
 * planner would size a grouping-sets pass by the row count and spill.
 */
export const conversationCountQuery = (scope: TimeReportScope): SQL => sql`
  SELECT s."bucket"::int AS "bucket", s."state", s."network", count(*)::int AS "count"
  FROM (
    SELECT width_bucket(f."outcomeOccurredAt", ${instantArray(scope.starts)}) AS "bucket",
           f."state", f."network"
    FROM "AdvertisingAttributionFact" f
    WHERE ${reportRowsWhere(scope, "conversationStarted", sql`f."state" IN ('attributed', 'organic')`)}
  ) s
  GROUP BY s."bucket", s."state", s."network"
`

/**
 * The phone count of {@link advertisingAttributionFactRepository.countPhonesByBucket}.
 * One per message is a plain count per bucket. The other modes count distinct
 * keys: `SELECT DISTINCT` per bucket, then once more for the whole range (the
 * row with a null bucket), which also sorts far faster than
 * `count(DISTINCT ...)` over a row value.
 */
export const phoneCountQuery = (
  scope: TimeReportScope,
  mode: AdsPhoneCountMode,
): SQL => {
  const bucket = sql`width_bucket(f."outcomeOccurredAt", ${instantArray(scope.starts)})`
  const rows = reportRowsWhere(
    scope,
    "phoneCaptured",
    sql`f."state" = 'attributed'`,
  )
  if (mode === "perMessage") {
    return sql`
      SELECT s."bucket"::int AS "bucket", count(*)::int AS "count"
      FROM (
        SELECT ${bucket} AS "bucket"
        FROM "AdvertisingAttributionFact" f
        WHERE ${rows}
      ) s
      GROUP BY s."bucket"
    `
  }
  const key =
    mode === "perAdClick"
      ? sql`f."contactId", f."referralEventId"`
      : sql`f."contactId"`
  const perBucket = sql`
    SELECT d."bucket"::int AS "bucket", count(*)::int AS "count"
    FROM (
      SELECT DISTINCT ${bucket} AS "bucket", ${key}
      FROM "AdvertisingAttributionFact" f
      WHERE ${rows}
    ) d
    GROUP BY d."bucket"
  `
  if (!scope.withTotals) {
    return perBucket
  }
  return sql`
    ${perBucket}
    UNION ALL
    SELECT NULL::int AS "bucket", count(*)::int AS "count"
    FROM (
      SELECT DISTINCT ${key}
      FROM "AdvertisingAttributionFact" f
      WHERE ${rows}
    ) t
  `
}

const sameInstant = (a: Date | null, b: Date | null): boolean =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null)

/** Whether a stored fact already says what `payload` says (revision and compute time aside). */
export const isSameFactPayload = (
  stored: AdvertisingAttributionFactModel,
  payload: AttributionFactPayload,
): boolean =>
  stored.state === payload.state &&
  stored.contactId === payload.contactId &&
  stored.contactInboxId === payload.contactInboxId &&
  stored.inboxId === payload.inboxId &&
  stored.channel === payload.channel &&
  stored.network === payload.network &&
  stored.adKey === payload.adKey &&
  stored.campaignId === payload.campaignId &&
  stored.referralEventId === payload.referralEventId &&
  sameInstant(stored.touchAt, payload.touchAt) &&
  sameInstant(stored.outcomeOccurredAt, payload.outcomeOccurredAt)

/**
 * Raw SQL for the FK-less, `workspaceId`-hash-partitioned
 * `AdvertisingAttributionFact` table. Every statement carries `workspaceId`
 * first so it prunes to one partition.
 */
export const advertisingAttributionFactRepository = {
  async deleteByContactIds(
    input: { contactIds: string[]; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<number> {
    const contactIds = Array.from(new Set(input.contactIds))
    if (contactIds.length === 0) {
      return 0
    }

    const result = await tx.execute<Record<string, unknown>>(sql`
      DELETE FROM "AdvertisingAttributionFact"
      WHERE "workspaceId" = ${input.workspaceId}::bigint
        AND "contactId" = ANY(ARRAY[${sql.join(
          contactIds.map((id) => sql`${id}`),
          sql`, `,
        )}]::bigint[])
    `)

    return result.rowCount ?? 0
  },

  /** The stored facts of one outcome type, by outcome key. */
  async findMany(
    input: {
      workspaceId: string
      outcomeType: AdsOutcomeType
      outcomeKeys: string[]
    },
    tx: DatabaseClient,
  ): Promise<AdvertisingAttributionFactModel[]> {
    if (input.outcomeKeys.length === 0) {
      return []
    }
    return await tx
      .select()
      .from(advertisingAttributionFactModel)
      .where(
        and(
          eq(advertisingAttributionFactModel.workspaceId, input.workspaceId),
          eq(advertisingAttributionFactModel.outcomeType, input.outcomeType),
          inArray(
            advertisingAttributionFactModel.outcomeKey,
            input.outcomeKeys,
          ),
          eq(
            advertisingAttributionFactModel.attributionVersion,
            LAST_TOUCH_7D_VERSION,
          ),
        ),
      )
  },

  /**
   * Writes a fact. `stored` is the row the caller read under the
   * per-contact-inbox lock (null when there is none), so the read and the write
   * cannot interleave with another writer. The revision is the stored one plus
   * one, but only when the payload changed; an unchanged payload writes
   * nothing, and a write whose revision is not higher than the stored one never
   * lands. Resolves whether a row was written.
   */
  async upsert(
    payload: AttributionFactPayload,
    stored: AdvertisingAttributionFactModel | null,
    tx: DatabaseClient,
    now: Date = new Date(),
  ): Promise<boolean> {
    if (stored && isSameFactPayload(stored, payload)) {
      return false
    }
    const revision = String(BigInt(stored?.revision ?? "0") + 1n)
    const result = await tx
      .insert(advertisingAttributionFactModel)
      .values({
        ...payload,
        attributionVersion: LAST_TOUCH_7D_VERSION,
        revision,
        computedAt: now,
      })
      .onConflictDoUpdate({
        target: [
          advertisingAttributionFactModel.workspaceId,
          advertisingAttributionFactModel.outcomeType,
          advertisingAttributionFactModel.outcomeKey,
          advertisingAttributionFactModel.attributionVersion,
        ],
        set: {
          outcomeOccurredAt: payload.outcomeOccurredAt,
          contactId: payload.contactId,
          contactInboxId: payload.contactInboxId,
          inboxId: payload.inboxId,
          channel: payload.channel,
          state: payload.state,
          network: payload.network,
          adKey: payload.adKey,
          campaignId: payload.campaignId,
          referralEventId: payload.referralEventId,
          touchAt: payload.touchAt,
          revision,
          computedAt: now,
        },
        setWhere: sql`${advertisingAttributionFactModel.revision} < ${revision}::bigint`,
      })
    return (result.rowCount ?? 0) > 0
  },

  /**
   * Counted conversation facts, by bucket, state and network. With
   * `withTotals`, the whole range is also counted by its own scan grouping, so
   * a total is never a sum of buckets.
   */
  async countConversationsByBucket(
    scope: TimeReportScope,
    tx: DatabaseClient = db,
  ): Promise<ConversationCountRow[]> {
    const result = await tx.execute<ConversationCountRow>(
      conversationCountQuery(scope),
    )
    return result.rows
  },

  /**
   * Phone facts credited to an ad, by bucket, counted by `mode`: one per
   * contact and ad click, one per contact, or one per message.
   */
  async countPhonesByBucket(
    scope: TimeReportScope,
    mode: AdsPhoneCountMode,
    tx: DatabaseClient = db,
  ): Promise<PhoneCountRow[]> {
    const result = await tx.execute<PhoneCountRow>(phoneCountQuery(scope, mode))
    return result.rows
  },

  /** Workspace ids after `after` (ascending), for a retention pass that walks every workspace. */
  async listWorkspaceIdsAfter(
    input: { after?: string; limit: number },
    tx: DatabaseClient = db,
  ): Promise<string[]> {
    const rows = await tx
      .select({ id: workspaceModel.id })
      .from(workspaceModel)
      .where(input.after ? gt(workspaceModel.id, input.after) : undefined)
      .orderBy(asc(workspaceModel.id))
      .limit(input.limit)
    return rows.map((row) => row.id)
  },

  /**
   * Deletes up to `limit` facts of one workspace and outcome type that
   * occurred before `before`, found by the (workspace, outcome type, time)
   * index and removed by their exact primary key. Resolves the rows deleted.
   */
  async deleteOccurredBefore(
    input: {
      workspaceId: string
      outcomeType: AdsOutcomeType
      before: Date
      limit: number
    },
    tx: DatabaseClient = db,
  ): Promise<number> {
    const result = await tx.execute<Record<string, unknown>>(sql`
      DELETE FROM "AdvertisingAttributionFact" f
      USING (
        SELECT "outcomeKey", "attributionVersion"
        FROM "AdvertisingAttributionFact"
        WHERE "workspaceId" = ${input.workspaceId}::bigint
          AND "outcomeType" = ${input.outcomeType}::"adsOutcomeType"
          AND "outcomeOccurredAt" < ${input.before.toISOString()}::timestamptz
        LIMIT ${input.limit}
      ) old
      WHERE f."workspaceId" = ${input.workspaceId}::bigint
        AND f."outcomeType" = ${input.outcomeType}::"adsOutcomeType"
        AND f."outcomeKey" = old."outcomeKey"
        AND f."attributionVersion" = old."attributionVersion"
    `)
    return result.rowCount ?? 0
  },
}
