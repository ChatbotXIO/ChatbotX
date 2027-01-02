import {
  type AnyColumn,
  and,
  type DatabaseClient,
  db,
  eq,
  gte,
  inArray,
  lt,
  max,
  type SQL,
  sql,
} from "../../client"
import {
  ADVERTISING_INSIGHT_METRIC_SET_VERSION,
  type AdvertisingNetwork,
} from "../../partials"
import {
  advertisingAccountModel,
  advertisingInsightCoverageModel,
  advertisingInsightDailyModel,
  advertisingSyncStateModel,
} from "../../schema"

/** An account's stored daily rows in a range: workspace and account scope, `[fromAt, toAt)` for chunk pruning, the local dates for the exact days. */
export type StoredDailyRange = {
  workspaceId: string
  advertisingAccountId: string
  fromAt: Date
  toAt: Date
  /** Account-local days, `YYYY-MM-DD`, both included. */
  fromDate: string
  toDate: string
}

/** What decides whether a report may read an account's stored daily ad rows. */
export type DailyAdReadState = {
  account: {
    id: string
    timezone: string | null
    currency: string | null
    /** Active and not removed: the only accounts a report reads from the store. */
    isActive: boolean
  }
  coverage: {
    coveredFromAt: Date
    coveredToAt: Date
    accountTimezone: string
    dataAsOf: Date
    lastCorrectionAt: Date | null
  } | null
  cadenceMinutes: number | null
}

const daily = advertisingInsightDailyModel

/** The ad level only: reports list ads, and an ad row is never double counted with a coarser level. */
const rangeCondition = (input: StoredDailyRange) =>
  and(
    eq(daily.workspaceId, input.workspaceId),
    eq(daily.advertisingAccountId, input.advertisingAccountId),
    eq(daily.entityLevel, "ad"),
    eq(daily.metricSetVersion, ADVERTISING_INSIGHT_METRIC_SET_VERSION),
    gte(daily.bucketStart, input.fromAt),
    lt(daily.bucketStart, input.toAt),
    sql`${daily.providerLocalDate} >= ${input.fromDate}::date`,
    sql`${daily.providerLocalDate} <= ${input.toDate}::date`,
  )

/** SUM keeps NULL when no row of the group has the number (the network did not send it), never 0. */
const sumText = (column: AnyColumn) => sql<string | null>`sum(${column})::text`

export const advertisingInsightReadRepository = {
  /** One row per ad: the range's sums of every additive metric (reach and frequency are never summed) and when its newest row was read. */
  async sumDailyByEntity(input: StoredDailyRange, tx: DatabaseClient = db) {
    return await tx
      .select({
        entityKey: daily.entityKey,
        spend: sumText(daily.spend),
        impressions: sumText(daily.impressions),
        clicksAll: sumText(daily.clicksAll),
        linkClicks: sumText(daily.linkClicks),
        messagingConversationsStarted: sumText(
          daily.messagingConversationsStarted,
        ),
        newMessagingConversations: sumText(daily.newMessagingConversations),
        leads: sumText(daily.leads),
        purchases: sumText(daily.purchases),
        purchaseValue: sumText(daily.purchaseValue),
        comments: sumText(daily.comments),
      })
      .from(daily)
      .where(rangeCondition(input))
      .groupBy(daily.entityKey)
  },

  /**
   * One row per ad of `entityKeys`: clicks and impressions summed over the
   * last window (`lastFromDate` to `toDate`) and the one before it (`fromDate`
   * to the day before `lastFromDate`), with how many stored days of each window
   * lack clicks or impressions. A sum over days with a missing number is a
   * partial sum: the caller must not compute a CTR from it.
   */
  async sumDailyCtrWindows(
    input: StoredDailyRange & {
      entityKeys: readonly string[]
      lastFromDate: string
    },
    tx: DatabaseClient = db,
  ) {
    if (input.entityKeys.length === 0) {
      return []
    }
    const isLast = sql`${daily.providerLocalDate} >= ${input.lastFromDate}::date`
    const isPrevious = sql`${daily.providerLocalDate} < ${input.lastFromDate}::date`
    const isMissing = sql`(${daily.clicksAll} is null or ${daily.impressions} is null)`
    const windowSum = (column: AnyColumn, window: SQL) =>
      sql<string | null>`sum(${column}) filter (where ${window})::text`
    const windowMissing = (window: SQL) =>
      sql<number>`count(*) filter (where ${window} and ${isMissing})::int`
    return await tx
      .select({
        entityKey: daily.entityKey,
        lastClicks: windowSum(daily.clicksAll, isLast),
        lastImpressions: windowSum(daily.impressions, isLast),
        lastMissing: windowMissing(isLast),
        previousClicks: windowSum(daily.clicksAll, isPrevious),
        previousImpressions: windowSum(daily.impressions, isPrevious),
        previousMissing: windowMissing(isPrevious),
      })
      .from(daily)
      .where(
        and(
          rangeCondition(input),
          inArray(daily.entityKey, [...input.entityKeys]),
        ),
      )
      .groupBy(daily.entityKey)
  },

  /** One row per local day: the spend of the account's ads, for the Overview chart. */
  async sumDailySpendByDay(input: StoredDailyRange, tx: DatabaseClient = db) {
    return await tx
      .select({
        localDate: sql<string>`${daily.providerLocalDate}::text`,
        spend: sumText(daily.spend),
      })
      .from(daily)
      .where(rangeCondition(input))
      .groupBy(daily.providerLocalDate)
  },

  /** The newest read time among the rows of the range (the "updated at" of a report that read them). */
  async findDailyDataAsOf(input: StoredDailyRange, tx: DatabaseClient = db) {
    const [row] = await tx
      .select({ dataAsOf: max(daily.dataAsOf) })
      .from(daily)
      .where(rangeCondition(input))
    return row?.dataAsOf ?? null
  },

  /**
   * What a report needs to decide whether it may read each account's stored
   * daily ad rows: the account (timezone, currency, whether it is active), the
   * covered interval of the current metric set and the daily insights cadence.
   * Three statements for any number of accounts, keyed by the network's
   * account id; an account we do not know is absent.
   */
  async findDailyAdReadStates(
    input: {
      workspaceId: string
      network: AdvertisingNetwork
      accountKeys: readonly string[]
    },
    tx: DatabaseClient = db,
  ) {
    if (input.accountKeys.length === 0) {
      return new Map<string, DailyAdReadState>()
    }
    const accounts = await tx
      .select({
        id: advertisingAccountModel.id,
        accountKey: advertisingAccountModel.accountKey,
        timezone: advertisingAccountModel.timezone,
        currency: advertisingAccountModel.currency,
        lifecycle: advertisingAccountModel.lifecycle,
        tombstonedAt: advertisingAccountModel.tombstonedAt,
      })
      .from(advertisingAccountModel)
      .where(
        and(
          eq(advertisingAccountModel.workspaceId, input.workspaceId),
          eq(advertisingAccountModel.network, input.network),
          inArray(advertisingAccountModel.accountKey, [...input.accountKeys]),
        ),
      )
    const accountIds = accounts.map((account) => account.id)
    if (accountIds.length === 0) {
      return new Map<string, DailyAdReadState>()
    }
    const [coverages, states] = await Promise.all([
      tx
        .select({
          advertisingAccountId:
            advertisingInsightCoverageModel.advertisingAccountId,
          coveredFromAt: advertisingInsightCoverageModel.coveredFromAt,
          coveredToAt: advertisingInsightCoverageModel.coveredToAt,
          accountTimezone: advertisingInsightCoverageModel.accountTimezone,
          dataAsOf: advertisingInsightCoverageModel.dataAsOf,
          lastCorrectionAt: advertisingInsightCoverageModel.lastCorrectionAt,
        })
        .from(advertisingInsightCoverageModel)
        .where(
          and(
            eq(advertisingInsightCoverageModel.workspaceId, input.workspaceId),
            inArray(
              advertisingInsightCoverageModel.advertisingAccountId,
              accountIds,
            ),
            eq(advertisingInsightCoverageModel.grain, "daily"),
            eq(advertisingInsightCoverageModel.entityLevel, "ad"),
            eq(
              advertisingInsightCoverageModel.metricSetVersion,
              ADVERTISING_INSIGHT_METRIC_SET_VERSION,
            ),
          ),
        ),
      tx
        .select({
          advertisingAccountId: advertisingSyncStateModel.advertisingAccountId,
          cadenceMinutes: advertisingSyncStateModel.cadenceMinutes,
        })
        .from(advertisingSyncStateModel)
        .where(
          and(
            eq(advertisingSyncStateModel.workspaceId, input.workspaceId),
            inArray(advertisingSyncStateModel.advertisingAccountId, accountIds),
            eq(advertisingSyncStateModel.kind, "insightsDaily"),
          ),
        ),
    ])
    const coverageByAccountId = new Map(
      coverages.map((row) => [row.advertisingAccountId, row]),
    )
    const cadenceByAccountId = new Map(
      states.map((row) => [row.advertisingAccountId, row.cadenceMinutes]),
    )
    return new Map<string, DailyAdReadState>(
      accounts.map((account) => {
        const coverage = coverageByAccountId.get(account.id)
        return [
          account.accountKey,
          {
            account: {
              id: account.id,
              timezone: account.timezone,
              currency: account.currency,
              isActive:
                account.lifecycle === "active" && account.tombstonedAt === null,
            },
            coverage: coverage
              ? {
                  coveredFromAt: coverage.coveredFromAt,
                  coveredToAt: coverage.coveredToAt,
                  accountTimezone: coverage.accountTimezone,
                  dataAsOf: coverage.dataAsOf,
                  lastCorrectionAt: coverage.lastCorrectionAt,
                }
              : null,
            cadenceMinutes: cadenceByAccountId.get(account.id) ?? null,
          },
        ]
      }),
    )
  },
}
