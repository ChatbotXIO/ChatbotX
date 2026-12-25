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
  | "orderStatus"
  | "paymentStatus"
  | "orderAcceptedAt"
  | "orderAcceptedAtSource"
  | "value"
  | "currency"
>

/** The order columns of a conversation or phone fact, which has none. */
export const NO_ORDER_COLUMNS = {
  orderStatus: null,
  paymentStatus: null,
  orderAcceptedAt: null,
  orderAcceptedAtSource: null,
  value: null,
  currency: null,
} as const satisfies Pick<
  AttributionFactPayload,
  | "orderStatus"
  | "paymentStatus"
  | "orderAcceptedAt"
  | "orderAcceptedAtSource"
  | "value"
  | "currency"
>

/** The rows a report reads: a workspace's facts in `[from, to)` and the filters. */
export type ReportRowsScope = {
  workspaceId: string
  from: Date
  to: Date
  network?: ContactActivityAdProvider
  channel?: string
  inboxIds?: string[]
}

/** What a time report reads: a workspace's facts in `[starts[0], to)` cut into the buckets that begin at `starts`. */
export type TimeReportScope = Omit<ReportRowsScope, "from"> & {
  /** Ascending bucket starts; the first is also the lower bound of the read. */
  starts: Date[]
  /** Also count distinct phones over the whole range, separately from the buckets. */
  withTotals: boolean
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

/** One group of order facts credited to an ad, by bucket, network and currency; `revenue` is a decimal text. */
export type OrderCountRow = {
  bucket: number
  network: ContactActivityAdProvider | null
  currency: string | null
  newOrders: number
  closedOrders: number
  unknownOrders: number
  revenue: string
}

/** Days after the winning click an accepted order still counts as closed. */
const ORDER_CLOSE_WINDOW_DAYS = 7

/** `ARRAY` literal of instants; ISO text only, bound as one parameter. */
const instantArray = (dates: Date[]): SQL =>
  sql`${`{${dates.map((date) => date.toISOString()).join(",")}}`}::timestamptz[]`

/** The rows every report scan reads: one workspace, one outcome type, still counting, in range and filters. */
export const reportRowsWhere = (
  scope: ReportRowsScope,
  outcomeType: AdsOutcomeType,
  extra: SQL,
): SQL => sql`f."workspaceId" = ${scope.workspaceId}::bigint
    AND f."attributionVersion" = ${LAST_TOUCH_7D_VERSION}
    AND f."outcomeType" = ${outcomeType}::"adsOutcomeType"
    AND f."outcomeOccurredAt" >= ${scope.from.toISOString()}::timestamptz
    AND f."outcomeOccurredAt" < ${scope.to.toISOString()}::timestamptz
    AND ${extra}
    ${scope.network ? sql`AND f."network" = ${scope.network}` : sql``}
    ${scope.channel ? sql`AND f."channel" = ${scope.channel}` : sql``}
    ${
      scope.inboxIds
        ? sql`AND f."inboxId" = ANY(${`{${scope.inboxIds.join(",")}}`}::bigint[])`
        : sql``
    }`

/** {@link reportRowsWhere} of a time report, read from its first bucket. */
const timeReportRowsWhere = (
  scope: TimeReportScope,
  outcomeType: AdsOutcomeType,
  extra: SQL,
): SQL => {
  const from = scope.starts[0]
  if (!from) {
    throw new Error("A time report needs at least one bucket")
  }
  return reportRowsWhere({ ...scope, from }, outcomeType, extra)
}

/** The distinct key of a phone under `mode` (one per message has none). */
export const phoneKeyOf = (
  mode: Exclude<AdsPhoneCountMode, "perMessage">,
): SQL =>
  mode === "perAdClick"
    ? sql`f."contactId", f."referralEventId"`
    : sql`f."contactId"`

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
    WHERE ${timeReportRowsWhere(scope, "conversationStarted", sql`f."state" IN ('attributed', 'organic')`)}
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
  const rows = timeReportRowsWhere(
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
  const key = phoneKeyOf(mode)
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

/**
 * Orders credited to an ad, grouped by `keys` (output alias → expression over
 * `f`) and currency. Closed: accepted (with evidence) within 7 days of the
 * winning click, not cancelled, not refunded. Unknown: past acceptance but
 * with no evidence of when. Revenue is the sum of closed orders, never mixed
 * across currencies. Shared by every order report.
 */
export const orderGroupsQuery = (
  keys: Record<string, SQL>,
  where: SQL,
): SQL => {
  const entries: [string, SQL][] = [
    ...Object.entries(keys),
    ["currency", sql`f."currency"`],
  ]
  const inner = sql.join(
    entries.map(([name, value]) => sql`${value} AS ${sql.identifier(name)}`),
    sql`, `,
  )
  const outer = sql.join(
    entries.map(([name]) => sql`s.${sql.identifier(name)}`),
    sql`, `,
  )
  return sql`
  SELECT ${outer},
         count(*)::int AS "newOrders",
         (count(*) FILTER (WHERE s."closed"))::int AS "closedOrders",
         (count(*) FILTER (WHERE s."unknown"))::int AS "unknownOrders",
         coalesce(sum(s."value") FILTER (WHERE s."closed"), 0)::text AS "revenue"
  FROM (
    SELECT ${inner}, f."value",
           (f."orderAcceptedAtSource" IS NOT NULL
             AND f."orderAcceptedAt" <= f."touchAt" + make_interval(days => ${ORDER_CLOSE_WINDOW_DAYS})
             AND f."orderStatus" IS DISTINCT FROM 'cancelled'
             AND f."paymentStatus" IS DISTINCT FROM 'refunded') AS "closed",
           (f."orderAcceptedAtSource" IS NULL
             AND f."orderStatus" IN ('accepted', 'shipped', 'concluded')) AS "unknown"
    FROM "AdvertisingAttributionFact" f
    WHERE ${where}
  ) s
  GROUP BY ${outer}
`
}

/** The order count of {@link advertisingAttributionFactRepository.countOrdersByBucket}. */
export const orderCountQuery = (scope: TimeReportScope): SQL =>
  orderGroupsQuery(
    {
      bucket: sql`width_bucket(f."outcomeOccurredAt", ${instantArray(scope.starts)})`,
      network: sql`f."network"`,
    },
    timeReportRowsWhere(scope, "orderCreated", sql`f."state" = 'attributed'`),
  )

const sameInstant = (a: Date | null, b: Date | null): boolean =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null)

/** Amounts compare as numbers: the column returns `12.500000` for a payload of `12.5`. */
const sameAmount = (a: string | null, b: string | null): boolean =>
  (a === null ? null : Number(a)) === (b === null ? null : Number(b))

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
  sameInstant(stored.outcomeOccurredAt, payload.outcomeOccurredAt) &&
  stored.orderStatus === payload.orderStatus &&
  stored.paymentStatus === payload.paymentStatus &&
  sameInstant(stored.orderAcceptedAt, payload.orderAcceptedAt) &&
  stored.orderAcceptedAtSource === payload.orderAcceptedAtSource &&
  sameAmount(stored.value, payload.value) &&
  stored.currency === payload.currency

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
          orderStatus: payload.orderStatus,
          paymentStatus: payload.paymentStatus,
          orderAcceptedAt: payload.orderAcceptedAt,
          orderAcceptedAtSource: payload.orderAcceptedAtSource,
          value: payload.value,
          currency: payload.currency,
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

  /** Order facts credited to an ad, by bucket, network and currency. */
  async countOrdersByBucket(
    scope: TimeReportScope,
    tx: DatabaseClient = db,
  ): Promise<OrderCountRow[]> {
    const result = await tx.execute<OrderCountRow>(orderCountQuery(scope))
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
