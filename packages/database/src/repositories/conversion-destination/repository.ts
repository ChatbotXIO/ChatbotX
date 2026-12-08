import type { MetaCapiChannel } from "@chatbotx.io/utils/meta-capi"
import { sql } from "drizzle-orm"
import {
  type DatabaseClient,
  db,
  type SQL,
  withLocalStatementTimeout,
} from "../../client"
import {
  CONVERSION_DESTINATIONS_MAX_PAGE,
  type ConversionDestinationClassification,
} from "../../partials/conversion-event"
import type { MetaCapiConnectionMethod } from "../../partials/meta-capi-setup"
import {
  adsConversionRuleModel,
  contactInboxModel,
  contactReferralEventModel,
  conversionDailyStatModel,
  conversionEventModel,
  integrationInstagramModel,
  type integrationMessengerModel,
  integrationWhatsappModel,
  metaCapiEventModel,
} from "../../schema"
import { likeContains } from "../../utils"
import {
  adsConversionRuleIntegrationColumn,
  integrationByChannel,
  supportedRowFilter,
} from "../meta-capi-destination/channels"

/** Writes of a stale lease or a redrive expiry land a bit after the maximum age. */
const DELIVERY_LAG_MARGIN_MS = 24 * 60 * 60 * 1000

/** The oldest `occurredAt` an event delivered at `deliveredSince` can have. */
const occurredLowerBound = (deliveredSince: Date, maxDeliveryLagMs: number) =>
  new Date(deliveredSince.getTime() - maxDeliveryLagMs - DELIVERY_LAG_MARGIN_MS)

export type ConversionDestinationConnection =
  | "connected"
  | "reconnect"
  | "notConnected"

/** What the read needs from the caller: time windows and the thresholds the setup state is derived with. */
export type ConversionDestinationFactsInput = {
  workspaceId: string
  /** Start of the reporting window (`REPORTING_LOOKBACK_DAYS` ago). */
  reportingSince: Date
  /** Start of the failure-rate window (24 hours ago). */
  failureWindowSince: Date
  /**
   * The oldest an event can be, by its `occurredAt`, when it is delivered (the
   * longest `maxEventAgeDays` a send accepts). The failure window counts the
   * delivery time (`recordedAt`); this bounds `occurredAt` beside it so the
   * hypertable reads only the chunks a delivery in the window can come from
   * (`DELIVERY_LAG_MARGIN_MS` is added: a stale-lease or redrive-expiry write
   * lands a little after the maximum age).
   */
  maxDeliveryLagMs: number
  adCustomersSince7d: Date
  /** The reporting window's first day in the workspace time zone, `YYYY-MM-DD` (the rolled-up days start here). */
  reportingSinceLocalDate: string
  /** The normalized sources a flow, trigger, manual, import or offline Meta send carries (not Auto send). */
  metaSendingSources: string[]
  /**
   * Bounds the failure-rate read: the newest this-many production send
   * attempts (`sent`/`failed`) of the failure window per destination. The
   * flow/manual fact is an exact probe, not a sample.
   */
  eventSampleLimit: number
  highFailureMinAttempts: number
  highFailureRatio: number
  /** Whether a channel needs the Meta events scope on our token (`resolveCapiConnection`). */
  scopeRequiredByChannel: Record<MetaCapiChannel, boolean>
  /** Whether WhatsApp's dedicated Conversions API connect is set up by the platform admin. */
  whatsappConfigured: boolean
}

/** Everything a destination's setup state is derived from; no token, no PII. */
export type ConversionDestinationFacts = {
  channel: MetaCapiChannel
  integrationId: string
  inboxId: string
  destinationKey: string
  name: string
  /** Instagram username or WhatsApp number; null for Messenger. */
  subtitle: string | null
  /** False for an Instagram Business Login integration: it has no Page and no dataset. */
  supported: boolean
  /** The channel's dedicated connect is not set up by the platform admin (WhatsApp). */
  platformUnconfigured: boolean
  capiScopeCheckedAt: Date | null
  datasetId: string | null
  capiDisconnectedAt: Date | null
  hasCapiAccessToken: boolean
  hasCapiScope: boolean
  capiTestEventCode: string | null
  capiLastTestedAt: Date | null
  capiLastTestSucceededAt: Date | null
  capiLastTestFailureCode: string | null
  capiLastConnectFailedAt: Date | null
  capiLastConnectFailureCode: string | null
  capiSettingsUpdatedAt: Date | null
  /** How the dedicated token was connected; null for rows connected before the column existed. */
  capiConnectionMethod: MetaCapiConnectionMethod | null
  /** The member who last changed the settings; null for a change made with an API token and for rows older than the column. */
  capiSettingsUpdatedById: string | null
  adCustomers7d: number
  adCustomers30d: number
  enabledRules: number
  totalRules: number
  /** Production `sent` + `failed` attempts among the newest `eventSampleLimit` ones in the failure window. */
  attempts24h: number
  failures24h: number
  lastSentAt: Date | null
  /** Any flow / trigger / manual / import event in the reporting window; only probed (else false) when no rule is enabled. */
  hasMetaCapiEvent: boolean
}

export type ConversionDestinationRow = ConversionDestinationFacts & {
  connection: ConversionDestinationConnection
  classification: ConversionDestinationClassification
  classRank: number
}

export type ConversionDestinationSort = "operational" | "adCustomers"

/** The position of the last returned row; which fields it holds follows the sort. */
export type ConversionDestinationCursor = {
  classRank: number
  adCustomers30d: number
  failures24h: number
  destinationKey: string
}

export type ConversionDestinationFilters = {
  classification?: ConversionDestinationClassification
  hasAdCustomers?: boolean
  channel?: MetaCapiChannel
  /**
   * Only the destinations an offline send accepts: a supported row whose
   * connection is `connected` (what `selectConnectedDestination` allows).
   */
  connected?: boolean
  /** Case-insensitive match on the destination name. */
  search?: string
}

export type ListConversionDestinationsInput = ConversionDestinationFactsInput &
  ConversionDestinationFilters & {
    sort: ConversionDestinationSort
    after?: ConversionDestinationCursor
    /** Capped at `CONVERSION_DESTINATIONS_MAX_PAGE`. */
    limit: number
  }

/** The cap of every read of the destinations relation. */
const READ_TIMEOUT = "5s"

type SortKey = keyof ConversionDestinationCursor

/** The order of each sort: the columns in precedence, each with its direction. */
export const conversionDestinationSortOrder = {
  operational: [
    { key: "classRank", direction: "asc" },
    { key: "adCustomers30d", direction: "desc" },
    { key: "failures24h", direction: "desc" },
    { key: "destinationKey", direction: "asc" },
  ],
  adCustomers: [
    { key: "adCustomers30d", direction: "desc" },
    { key: "destinationKey", direction: "asc" },
  ],
} as const satisfies Record<
  ConversionDestinationSort,
  { key: SortKey; direction: "asc" | "desc" }[]
>

/** The destination key is ordered in the `C` collation so SQL and code agree. */
const sortExpr = {
  classRank: sql`"classRank"`,
  adCustomers30d: sql`"adCustomers30d"`,
  failures24h: sql`"failures24h"`,
  destinationKey: sql`"destinationKey" COLLATE "C"`,
} as const satisfies Record<SortKey, SQL>

/** Compares two list positions the way `listInventory` orders rows (negative: `a` comes first). */
export function compareConversionDestinationPositions(
  sort: ConversionDestinationSort,
  a: ConversionDestinationCursor,
  b: ConversionDestinationCursor,
): number {
  for (const { key, direction } of conversionDestinationSortOrder[sort]) {
    const left = a[key]
    const right = b[key]
    if (left !== right) {
      const ascending = left < right ? -1 : 1
      return direction === "asc" ? ascending : -ascending
    }
  }
  return 0
}

/**
 * The step-1 reason that is not a plain "not connected": a capability limit
 * (Instagram Business Login, or a WhatsApp number the platform admin has not
 * set up for the dedicated connect).
 */
const UNAVAILABLE = sql`(NOT supported OR ("platformUnconfigured" AND connection = 'notConnected'))`

const timestamp = (value: Date): SQL => sql`${value.toISOString()}::timestamptz`

/**
 * Per-channel branch of the destination inventory. Everything channel-specific
 * is decided here (the table, the labels, the supported rows, whether the
 * channel needs the events scope), so the shared SQL below is channel-agnostic.
 */
type ChannelBranch = {
  channel: MetaCapiChannel
  table:
    | typeof integrationMessengerModel
    | typeof integrationInstagramModel
    | typeof integrationWhatsappModel
  subtitle: SQL
  supported: SQL
  platformUnconfigured: (input: ConversionDestinationFactsInput) => SQL
}

const channelBranches: ChannelBranch[] = [
  {
    channel: "messenger",
    table: integrationByChannel.messenger,
    subtitle: sql`NULL::text`,
    supported: supportedRowFilter.messenger,
    platformUnconfigured: () => sql`FALSE`,
  },
  {
    channel: "instagram",
    table: integrationByChannel.instagram,
    subtitle: sql`${integrationInstagramModel.username}`,
    supported: supportedRowFilter.instagram,
    platformUnconfigured: () => sql`FALSE`,
  },
  {
    channel: "whatsapp",
    table: integrationByChannel.whatsapp,
    subtitle: sql`NULLIF(${integrationWhatsappModel.displayPhoneNumber}, '')`,
    supported: supportedRowFilter.whatsapp,
    platformUnconfigured: (input) =>
      input.whatsappConfigured ? sql`FALSE` : sql`TRUE`,
  },
]

const branchSql = (
  branch: ChannelBranch,
  input: ConversionDestinationFactsInput,
): SQL => {
  const { channel, table } = branch
  const channelLiteral = sql.raw(`'${channel}'`)
  const sendsWithoutScope = input.scopeRequiredByChannel[channel]
    ? sql`FALSE`
    : sql`TRUE`
  return sql`
    SELECT ${channelLiteral}::text AS channel,
      ${table.id} AS "integrationId",
      ${table.inboxId} AS "inboxId",
      ${sql.raw(`'meta:${channel}:'`)} || ${table.inboxId}::text AS "destinationKey",
      ${table.name} AS name,
      ${branch.subtitle} AS subtitle,
      ${branch.supported} AS supported,
      ${branch.platformUnconfigured(input)} AS "platformUnconfigured",
      ${table.datasetId} AS "datasetId",
      ${table.capiScopeCheckedAt} AS "capiScopeCheckedAt",
      ${table.capiDisconnectedAt} AS "capiDisconnectedAt",
      (${table.capiAccessToken} IS NOT NULL) AS "hasCapiAccessToken",
      ${table.hasCapiScope} AS "hasCapiScope",
      ${table.capiTestEventCode} AS "capiTestEventCode",
      ${table.capiLastTestedAt} AS "capiLastTestedAt",
      ${table.capiLastTestSucceededAt} AS "capiLastTestSucceededAt",
      ${table.capiLastTestFailureCode}::text AS "capiLastTestFailureCode",
      ${table.capiLastConnectFailedAt} AS "capiLastConnectFailedAt",
      ${table.capiLastConnectFailureCode}::text AS "capiLastConnectFailureCode",
      ${table.capiSettingsUpdatedAt} AS "capiSettingsUpdatedAt",
      ${table.capiConnectionMethod}::text AS "capiConnectionMethod",
      ${table.capiSettingsUpdatedById}::text AS "capiSettingsUpdatedById",
      -- The newest production send, kept on the integration row by the terminal transition (throttled), the
      -- history backfill and the stats rollup repair (never probed from ConversionEvent); only one inside the reporting window counts.
      CASE WHEN ${table.capiLastSentAt} >= ${timestamp(input.reportingSince)}
        THEN ${table.capiLastSentAt} END AS "lastSentAt",
      -- Mirrors resolveCapiConnection (connection-state.ts).
      CASE
        WHEN ${table.capiDisconnectedAt} IS NOT NULL OR ${table.datasetId} IS NULL THEN 'notConnected'
        WHEN ${table.capiAccessToken} IS NOT NULL OR ${table.hasCapiScope} OR ${sendsWithoutScope} THEN 'connected'
        ELSE 'reconnect'
      END AS connection
    FROM ${table}
    WHERE ${table.workspaceId} = ${input.workspaceId}::bigint`
}

/**
 * The shared relation: every Meta destination of the workspace with its setup
 * facts, its classification and its `classRank`, as CTEs ending in `ranked`.
 * One definition serves the inventory page, the class counts and the batched
 * setup-input load, so they can never disagree. `inboxIds` narrows the
 * destinations (and so the per-destination event reads) to those keys.
 */
const keyFilterSql = (
  keys: { channel: MetaCapiChannel; inboxId: string }[],
): SQL =>
  keys.length === 0
    ? sql`WHERE FALSE`
    : sql`WHERE (all_dest.channel, all_dest."inboxId"::text) IN (${sql.join(
        keys.map((key) => sql`(${key.channel}, ${key.inboxId})`),
        sql`, `,
      )})`

/** The daily stat rows of a source that sends to Meta; no such source matches nothing (an empty `IN ()` is a syntax error). */
const metaSendingSourceFilter = (sources: string[]): SQL =>
  sources.length === 0
    ? sql`FALSE`
    : sql`st.source IN (${sql.join(
        sources.map((source) => sql`${source}::"conversionSource"`),
        sql`, `,
      )})`

/** The shared relation as SQL, exported so plan tests can EXPLAIN the real query. */
export const conversionDestinationRankedSql = (
  input: ConversionDestinationFactsInput,
  keys?: { channel: MetaCapiChannel; inboxId: string }[],
): SQL => {
  const keyFilter = keys ? keyFilterSql(keys) : sql``
  const ws = sql`${input.workspaceId}::bigint`
  return sql`
    WITH dest AS (
      SELECT * FROM (
        ${sql.join(
          channelBranches.map((branch) => branchSql(branch, input)),
          sql` UNION ALL `,
        )}
      ) all_dest
      ${keyFilter}
    ),
    ad AS (
      SELECT ci."inboxId" AS "inboxId",
        count(DISTINCT e."contactId") FILTER (WHERE e."occurredAt" >= ${timestamp(input.adCustomersSince7d)})::int AS c7,
        count(DISTINCT e."contactId")::int AS c30
      FROM ${contactReferralEventModel} e
      JOIN ${contactInboxModel} ci ON ci.id = e."contactInboxId"
      WHERE e."workspaceId" = ${ws}
        AND e."type" = 'ad'
        AND e."provider" = 'meta'
        AND e."occurredAt" >= ${timestamp(input.reportingSince)}
      GROUP BY ci."inboxId"
    ),
    rules AS (
      ${sql.join(
        Object.entries(adsConversionRuleIntegrationColumn).map(
          ([channel, column]) => sql`
          SELECT ${sql.raw(`'${channel}'`)}::text AS channel, ${column} AS "integrationId",
            count(*) FILTER (WHERE enabled)::int AS enabled, count(*)::int AS total
          FROM ${adsConversionRuleModel}
          WHERE "workspaceId" = ${ws} AND ${column} IS NOT NULL
          GROUP BY ${column}`,
        ),
        sql` UNION ALL `,
      )}
    ),
    -- The workspace's in-flight Meta CAPI rows, reduced to the integrations that have any. MATERIALIZED:
    -- one scan of MetaCapiEvent_inFlight_workspaceId_occurredAt_id_idx, evaluated at first use, shared by
    -- every destination (a correlated probe per destination would re-read a burst once per destination).
    -- The raw rows first, then the distinct: a DISTINCT over the table itself can be planned as a
    -- skip scan of the (channel, integrationId) index, which walks every workspace's rows.
    inflight_raw AS MATERIALIZED (
      SELECT m.channel, m."integrationId"
      FROM ${metaCapiEventModel} m
      WHERE m."workspaceId" = ${ws}
        AND m."capiStatus" IN ('pending', 'sending')
        AND m."occurredAt" >= ${timestamp(input.reportingSince)}
        AND m.source <> 'manualTest'
    ),
    inflight AS MATERIALIZED (
      SELECT DISTINCT channel, "integrationId" FROM inflight_raw
    ),
    facts AS (
      SELECT dest.*,
        COALESCE(ad.c7, 0) AS "adCustomers7d",
        COALESCE(ad.c30, 0) AS "adCustomers30d",
        COALESCE(rules.enabled, 0) AS "enabledRules",
        COALESCE(rules.total, 0) AS "totalRules",
        fr."attempts24h", fr."failures24h",
        -- Only asked when no rule is enabled (it only matters then): a flow, trigger, manual,
        -- import or offline send of the reporting window. Finished sends come from the daily
        -- stats of this one destination (the recompute covers today, so no upper bound on the
        -- day); sends that have not finished yet (a flow is a source from its first run) from the
        -- in-flight rows of this integration, through MetaCapiEvent_inFlight_workspaceId_occurredAt_id_idx.
        -- Trade-off: an event that finished since the last rollup (about 5 minutes) is in neither
        -- yet. Older finished working rows are never read. The in-flight rows are read once for the
        -- whole request (CTE inflight), not once per destination. The CASE keeps the probe lazy and
        -- limits it to the rows that read it: a connected, supported destination with no enabled rule
        -- (classification and deriveSetupState look at it for no other row).
        CASE WHEN COALESCE(rules.enabled, 0) = 0 AND dest.supported AND dest.connection = 'connected' THEN (
          EXISTS (
            SELECT 1 FROM ${conversionDailyStatModel} st
            WHERE st."workspaceId" = ${ws}
              AND st."destinationKey" = dest."destinationKey"
              AND st.period = 'day'
              AND st."localDate" >= ${input.reportingSinceLocalDate}::date
              AND ${metaSendingSourceFilter(input.metaSendingSources)}
          )
          OR EXISTS (
            SELECT 1 FROM inflight i
            WHERE i.channel = dest.channel AND i."integrationId" = dest."integrationId"
          )
        ) ELSE FALSE END AS "hasMetaCapiEvent"
      FROM dest
      LEFT JOIN ad ON ad."inboxId" = dest."inboxId"
      LEFT JOIN rules ON rules.channel = dest.channel AND rules."integrationId" = dest."integrationId"
      -- Reads through ConversionEvent_workspaceId_destKey_status_recordedAt_idx, by the time
      -- the event was delivered (recordedAt), not the time it happened: a sale of last month that a
      -- file import sent today is a send of today. The occurredAt bound only keeps the read to the
      -- chunks such a delivery can come from.
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS "attempts24h",
          count(*) FILTER (WHERE a.status = 'failed')::int AS "failures24h"
        FROM (
          SELECT u.status
          FROM (
            (SELECT e.status, e."recordedAt"
              FROM ${conversionEventModel} e
              WHERE e."workspaceId" = ${ws}
                AND e."destinationKey" = dest."destinationKey"
                AND e.status = 'sent'
                AND e."isTest" = false
                AND e."recordedAt" >= ${timestamp(input.failureWindowSince)}
                AND e."occurredAt" >= ${timestamp(occurredLowerBound(input.failureWindowSince, input.maxDeliveryLagMs))}
              ORDER BY e."recordedAt" DESC
              LIMIT ${input.eventSampleLimit})
            UNION ALL
            (SELECT e.status, e."recordedAt"
              FROM ${conversionEventModel} e
              WHERE e."workspaceId" = ${ws}
                AND e."destinationKey" = dest."destinationKey"
                AND e.status = 'failed'
                AND e."isTest" = false
                AND e."recordedAt" >= ${timestamp(input.failureWindowSince)}
                AND e."occurredAt" >= ${timestamp(occurredLowerBound(input.failureWindowSince, input.maxDeliveryLagMs))}
              ORDER BY e."recordedAt" DESC
              LIMIT ${input.eventSampleLimit})
          ) u
          ORDER BY u."recordedAt" DESC
          LIMIT ${input.eventSampleLimit}
        ) a
      ) fr ON TRUE
    ),
    classified AS (
      -- Mirrors deriveSetupState (setup-state.ts): one reason per row, strongest first.
      SELECT facts.*,
        CASE
          WHEN ${UNAVAILABLE} THEN 'unavailable'
          WHEN connection = 'notConnected' THEN
            CASE WHEN "capiLastConnectFailedAt" IS NOT NULL THEN 'needsAttention' ELSE 'notConnected' END
          WHEN connection = 'reconnect' THEN 'needsAttention'
          WHEN "capiLastConnectFailedAt" IS NOT NULL
            OR ("attempts24h" >= ${input.highFailureMinAttempts}
                AND "failures24h"::double precision / NULLIF("attempts24h", 0) >= ${input.highFailureRatio}::double precision)
            OR ("capiLastTestFailureCode" IS NOT NULL
                AND ("lastSentAt" IS NULL OR COALESCE("lastSentAt" < "capiLastTestedAt", FALSE)))
            THEN 'needsAttention'
          WHEN COALESCE("capiTestEventCode", '') <> ''
            OR ("enabledRules" = 0 AND NOT "hasMetaCapiEvent") THEN 'setupNotFinished'
          WHEN "lastSentAt" IS NULL THEN 'waiting'
          ELSE 'ready'
        END AS classification
      FROM facts
    ),
    ranked AS (
      -- Mirrors classRankOf (setup-state.ts).
      SELECT classified.*,
        CASE
          WHEN classification = 'needsAttention' THEN 0
          WHEN classification = 'setupNotFinished' AND "adCustomers30d" > 0 THEN 1
          WHEN classification = 'ready' THEN 2
          WHEN classification = 'notConnected' AND "adCustomers30d" > 0 THEN 3
          ELSE 4
        END AS "classRank"
      FROM classified
    )`
}

type RawRow = Omit<
  ConversionDestinationRow,
  | "capiDisconnectedAt"
  | "capiScopeCheckedAt"
  | "capiLastTestedAt"
  | "capiLastTestSucceededAt"
  | "capiLastConnectFailedAt"
  | "capiSettingsUpdatedAt"
  | "lastSentAt"
> & {
  capiDisconnectedAt: Date | string | null
  capiScopeCheckedAt: Date | string | null
  capiLastTestedAt: Date | string | null
  capiLastTestSucceededAt: Date | string | null
  capiLastConnectFailedAt: Date | string | null
  capiSettingsUpdatedAt: Date | string | null
  lastSentAt: Date | string | null
}

const toDate = (value: Date | string | null): Date | null =>
  value === null ? null : new Date(value)

const toRow = (row: RawRow): ConversionDestinationRow => ({
  ...row,
  capiDisconnectedAt: toDate(row.capiDisconnectedAt),
  capiScopeCheckedAt: toDate(row.capiScopeCheckedAt),
  capiLastTestedAt: toDate(row.capiLastTestedAt),
  capiLastTestSucceededAt: toDate(row.capiLastTestSucceededAt),
  capiLastConnectFailedAt: toDate(row.capiLastConnectFailedAt),
  capiSettingsUpdatedAt: toDate(row.capiSettingsUpdatedAt),
  lastSentAt: toDate(row.lastSentAt),
})

const adCustomersFilterSql = (hasAdCustomers: boolean | undefined) => {
  if (hasAdCustomers === undefined) {
    return
  }
  return hasAdCustomers ? sql`"adCustomers30d" > 0` : sql`"adCustomers30d" = 0`
}

const filterSql = (filters: ConversionDestinationFilters): SQL[] =>
  [
    filters.classification
      ? sql`classification = ${filters.classification}`
      : undefined,
    adCustomersFilterSql(filters.hasAdCustomers),
    filters.channel ? sql`channel = ${filters.channel}` : undefined,
    filters.connected
      ? sql`(supported AND connection = 'connected')`
      : undefined,
    filters.search
      ? sql`name ILIKE ${likeContains(filters.search)}`
      : undefined,
  ].filter((filter) => filter !== undefined)

/** `(a, b, c) after (x, y, z)` with a direction per column, as an OR of prefix-equal comparisons. */
const afterSql = (
  columns: ReadonlyArray<{ key: SortKey; direction: "asc" | "desc" }>,
  after: ConversionDestinationCursor,
): SQL => {
  const branches = columns.map((column, index) => {
    const equalPrefix = columns
      .slice(0, index)
      .map(
        (previous) => sql`${sortExpr[previous.key]} = ${after[previous.key]}`,
      )
    const expr = sortExpr[column.key]
    const compare =
      column.direction === "asc"
        ? sql`${expr} > ${after[column.key]}`
        : sql`${expr} < ${after[column.key]}`
    return sql`(${sql.join([...equalPrefix, compare], sql` AND `)})`
  })
  return sql`(${sql.join(branches, sql` OR `)})`
}

/**
 * Runs a read of the shared relation under the statement timeout. Its own (nested, when `tx` is one)
 * transaction, and the caller's timeout is put back afterwards so the cap never outlives the read.
 */
const withStatementTimeout = <T>(
  tx: DatabaseClient,
  read: (inner: DatabaseClient) => Promise<T>,
): Promise<T> =>
  tx.transaction(
    async (inner) =>
      await withLocalStatementTimeout(inner, READ_TIMEOUT, () => read(inner)),
  )

export const conversionDestinationRepository = {
  /**
   * One keyset page of the workspace's Meta destinations. The 30-day
   * ad-customer aggregate, the per-destination event facts and the
   * classification are all joined in before ordering and paging, so the page
   * boundary is exact and nothing is sorted after paging. Statement timeout 5 s.
   */
  async listInventory(
    input: ListConversionDestinationsInput,
    tx: DatabaseClient = db,
  ): Promise<ConversionDestinationRow[]> {
    const columns = conversionDestinationSortOrder[input.sort]
    const where = [
      ...filterSql(input),
      input.after ? afterSql(columns, input.after) : undefined,
    ].filter((filter) => filter !== undefined)
    const limit = Math.min(input.limit, CONVERSION_DESTINATIONS_MAX_PAGE)

    return await withStatementTimeout(tx, async (inner) => {
      const result = await inner.execute<RawRow>(sql`
        ${conversionDestinationRankedSql(input)}
        SELECT * FROM ranked
        ${where.length > 0 ? sql`WHERE ${sql.join(where, sql` AND `)}` : sql``}
        ORDER BY ${sql.join(
          columns.map(
            (column) =>
              sql`${sortExpr[column.key]} ${column.direction === "asc" ? sql`ASC` : sql`DESC`}`,
          ),
          sql`, `,
        )}
        LIMIT ${limit}
      `)
      return result.rows.map(toRow)
    })
  },

  /** The setup facts of the named destinations: the same relation as the inventory, restricted before the event reads. */
  async listByKeys(
    input: ConversionDestinationFactsInput & {
      keys: { channel: MetaCapiChannel; inboxId: string }[]
    },
    tx: DatabaseClient = db,
  ): Promise<ConversionDestinationRow[]> {
    if (input.keys.length === 0) {
      return []
    }
    return await withStatementTimeout(tx, async (inner) => {
      const result = await inner.execute<RawRow>(sql`
        ${conversionDestinationRankedSql(input, input.keys)}
        SELECT * FROM ranked
      `)
      return result.rows.map(toRow)
    })
  },

  /**
   * Destinations per classification, over the whole workspace (mutually
   * exclusive). `connected` is how many of them hold a connection (connected or
   * needing a reconnect), whatever their classification: a first connect that
   * failed is not one of them.
   */
  async countByClassification(
    input: ConversionDestinationFactsInput,
    tx: DatabaseClient = db,
  ): Promise<
    {
      classification: ConversionDestinationClassification
      count: number
      connected: number
    }[]
  > {
    return await withStatementTimeout(tx, async (inner) => {
      const result = await inner.execute<{
        classification: ConversionDestinationClassification
        count: number
        connected: number
      }>(sql`
        ${conversionDestinationRankedSql(input)}
        SELECT classification,
          count(*)::int AS count,
          (count(*) FILTER (WHERE connection <> 'notConnected'))::int AS connected
        FROM ranked GROUP BY classification
      `)
      return result.rows
    })
  },
}
