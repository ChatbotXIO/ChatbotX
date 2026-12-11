import {
  utcMonthBounds,
  utcMonthStart,
} from "@chatbotx.io/analytics/mac-period"
import {
  type DeploymentUsagePeriodFigures,
  deploymentQuotaRepository,
} from "@chatbotx.io/database/repositories/deployment-quota"
import { workspaceBotMessageUsageRepository } from "@chatbotx.io/database/repositories/workspace-bot-message-usage"
import { workspaceMacRepository } from "@chatbotx.io/database/repositories/workspace-mac"
import { deploymentQuotaModel } from "@chatbotx.io/database/schema"
import type { DeploymentQuotaModel } from "@chatbotx.io/database/types"
import {
  cacheConnections,
  distributedLock,
  distributedStore,
} from "@chatbotx.io/redis"
import {
  cacheKeyFor,
  DEPLOYMENT_PERIOD_METRICS,
  DEPLOYMENT_QUOTA_ID,
  DEPLOYMENT_QUOTA_LABEL,
  DEPLOYMENT_QUOTA_PERIOD_FIELD,
  LIVE_COUNTER_APPLY_CODES,
  LIVE_COUNTER_APPLY_LUA,
  LIVE_COUNTER_OPS,
  type LiveCounterOp,
} from "@chatbotx.io/utils"
import { isEnterprise } from "../../keys"
import { logger } from "../../logger"
import {
  type QuotaLevelStore,
  type QuotaRow,
  readQuotaMetric,
  type TeamMemberScope,
} from "../../quota-shared/level-store"
import {
  LiveCounterStore,
  parseLiveCount,
  type QuotaMetric,
} from "../../quota-shared/live-counter-store"
import { type LicenseQuotaMetric, resolveLicenseLimitsByMetric } from "./schema"
import { getLicense, isLicenseEntitled } from "./service"

type DeploymentMetric = Exclude<QuotaMetric, "subAccounts">

/**
 * Counters written per message / contact: a DB write per event would hammer
 * the one hot row, so they live in Redis between syncs and `reconcile`
 * grounds the DB columns on a schedule. `contacts` has no license limit: it
 * is display-only and `reconcile` copies its live counter into the row.
 */
const REDIS_ONLY_METRICS: ReadonlySet<QuotaMetric> = new Set([
  "contacts",
  "mac",
  "botMessages",
  "monthlyBotMessages",
])

/** The period counters: they restart every UTC month. */
const PERIOD_METRICS: readonly QuotaMetric[] = DEPLOYMENT_PERIOD_METRICS

/**
 * The metrics whose usage `reconcile` overwrites from a count. It holds their
 * enforcement locks only while it counts and writes, so a concurrent create is
 * never overwritten by an older count.
 */
const COUNTED_METRICS = ["workspaces", "channels", "teamMembers"] as const

const LOCK_TIMEOUT_SECONDS = 30

/** The reconcile count must fail well before the lock it runs under expires. */
const COUNT_STATEMENT_TIMEOUT = "20s" as const

/** Warn when a locked section has used this share of the lock lifetime. */
const LOCK_LIFETIME_WARN_RATIO = 0.7

/**
 * A closing month whose record failed: kept in Redis so later syncs retry it
 * while the counters already moved on to the new month.
 */
const PENDING_CLOSE_INDEX_KEY = cacheKeyFor(
  DEPLOYMENT_QUOTA_LABEL,
  "pending-close-index",
)
/** One record per closing period, so a second failure never overwrites the first. */
const pendingCloseKey = (periodIso: string): string =>
  cacheKeyFor(DEPLOYMENT_QUOTA_LABEL, `pending-close:${periodIso}`)
const PENDING_CLOSE_TTL_SECONDS = 90 * 24 * 60 * 60

/** The live figures `reconcile` reads once and writes back. */
interface LiveFigures {
  botMessagesUsed: number
  client: Awaited<ReturnType<typeof cacheConnections.useExisting>>
  contactsUsed: number
  hasPeriodMarker: boolean
  liveKey: string
  macUsed: number
  monthlyBotMessagesUsed: number
  periodIso: string
  resetPeriod: boolean
}

interface PendingClose {
  figures: DeploymentUsagePeriodFigures
  licenseId: string
  periodEnd: string
  periodStart: string
}

/** The enforcement lock serializing check-then-consume of one deployment metric. */
export const deploymentQuotaLockKey = (metric: QuotaMetric): string =>
  `quota:deployment:${metric}`

const currentPeriodStart = (): Date => utcMonthStart(new Date())

const currentPeriodIso = (): string => currentPeriodStart().toISOString()

const isPeriodMetric = (metric: QuotaMetric): boolean =>
  PERIOD_METRICS.includes(metric)

/**
 * Stored usage of one metric. A period counter of a row still on another
 * month is last month's usage, so it reads as 0 for this month.
 */
const usedOf = (
  row: DeploymentQuotaModel | null,
  metric: QuotaMetric,
): number => {
  if (!row || metric === "subAccounts") {
    return 0
  }
  if (
    isPeriodMetric(metric) &&
    row.periodStart?.getTime() !== currentPeriodStart().getTime()
  ) {
    return 0
  }
  return row[`${metric}Used` as `${DeploymentMetric}Used`]
}

/**
 * The hard ceilings the gate enforces, by metric (`null` = unlimited). Limits
 * apply only while the license is entitled (`valid`, `grace`); otherwise every
 * metric is unlimited. The one place limits are read from the license.
 */
const hardCeilingsOf = (
  license: Awaited<ReturnType<typeof getLicense>>,
): Partial<Record<LicenseQuotaMetric, number | null>> => {
  const ceilings: Partial<Record<LicenseQuotaMetric, number | null>> = {}
  if (!isLicenseEntitled(license.state)) {
    return ceilings
  }
  for (const { metric, resolved } of resolveLicenseLimitsByMetric(license)) {
    ceilings[metric] = resolved?.hardCeiling ?? null
  }
  return ceilings
}

/** Runs `fn` holding the enforcement locks of `metrics`, taken in a fixed order. */
const withMetricLocks = <T>(
  metrics: readonly QuotaMetric[],
  fn: () => Promise<T>,
): Promise<T> => {
  const timed = async (): Promise<T> => {
    const startedAt = Date.now()
    try {
      return await fn()
    } finally {
      const elapsedMs = Date.now() - startedAt
      if (elapsedMs > LOCK_TIMEOUT_SECONDS * 1000 * LOCK_LIFETIME_WARN_RATIO) {
        logger.warn(
          { elapsedMs, lockSeconds: LOCK_TIMEOUT_SECONDS, metrics },
          "deployment-quota: a locked section is close to the lock lifetime",
        )
      }
    }
  }
  return metrics.reduceRight<() => Promise<T>>(
    (inner, metric) => () =>
      distributedLock.runExclusive({
        key: deploymentQuotaLockKey(metric),
        timeoutInSeconds: LOCK_TIMEOUT_SECONDS,
        fn: inner,
      }),
    timed,
  )()
}

/**
 * The enterprise license deployment pool: deployment-wide usage stored on the
 * singleton `DeploymentQuota` row, gated by the limits of the signed license.
 * It is one enforcement level ({@link QuotaLevelStore}); limits are overlaid
 * on every read and never stored, so a DB or Redis edit cannot raise one.
 * Outside the enterprise edition every method is a no-op / returns null.
 */
class DeploymentQuotaService implements QuotaLevelStore {
  readonly id = DEPLOYMENT_QUOTA_ID

  private storeInstance: LiveCounterStore<DeploymentQuotaModel> | undefined

  /**
   * Built on first use, not at import: the quota-enforcement graph imports
   * this module everywhere, and the table only matters on the enterprise
   * edition.
   */
  private get store(): LiveCounterStore<DeploymentQuotaModel> {
    this.storeInstance ??= new LiveCounterStore<DeploymentQuotaModel>({
      label: DEPLOYMENT_QUOTA_LABEL,
      table: deploymentQuotaModel,
      idColumn: deploymentQuotaModel.id,
      idKey: "id",
      usedColumns: {
        workspaces: deploymentQuotaModel.workspacesUsed,
        channels: deploymentQuotaModel.channelsUsed,
        teamMembers: deploymentQuotaModel.teamMembersUsed,
        contacts: deploymentQuotaModel.contactsUsed,
        mac: deploymentQuotaModel.macUsed,
        botMessages: deploymentQuotaModel.botMessagesUsed,
        monthlyBotMessages: deploymentQuotaModel.monthlyBotMessagesUsed,
      },
      getUsed: usedOf,
      fetchRow: () => deploymentQuotaRepository.find(),
      period: {
        field: DEPLOYMENT_QUOTA_PERIOD_FIELD,
        metrics: PERIOD_METRICS,
        currentIso: currentPeriodIso,
      },
    })
    return this.storeInstance
  }

  /** Whether the deployment level exists at all (enterprise edition only). */
  isEnabled(): boolean {
    return isEnterprise()
  }

  private async getStoredRow(): Promise<DeploymentQuotaModel | null> {
    const cached = await this.store.getCachedRow(this.id)
    if (cached) {
      return cached
    }
    const row = await deploymentQuotaRepository.find()
    if (row) {
      await this.store.putCachedRow(this.id, row)
    }
    return row
  }

  /**
   * The hard ceiling the gate enforces for `metric` (`null` = unlimited).
   * Limits apply only while the license is entitled (`valid`, `grace`). Read
   * from the cached license, never from the stored row.
   */
  private async limitOf(metric: QuotaMetric): Promise<number | null> {
    const ceilings = hardCeilingsOf(await getLicense())
    return ceilings[metric as LicenseQuotaMetric] ?? null
  }

  /**
   * Applies `op` to the live counter of `metric` in one round trip, rolling a
   * period counter to the current month first (`LIVE_COUNTER_APPLY_LUA`). A
   * missing field is cold-seeded from the row and retried once; `null` when
   * it is still missing. Redis errors propagate.
   */
  private async applyLive(
    metric: QuotaMetric,
    op: LiveCounterOp,
    amount: number,
  ): Promise<{ applied: boolean; value: number } | null> {
    const client = await cacheConnections.useExisting()
    const key = this.store.liveKey(this.id)
    const periodIso = isPeriodMetric(metric) ? currentPeriodIso() : ""
    const run = async () =>
      (await client.eval(
        LIVE_COUNTER_APPLY_LUA,
        1,
        key,
        periodIso,
        metric,
        op,
        String(amount),
      )) as [code: number, value: number]
    let [code, value] = await run()
    if (code === LIVE_COUNTER_APPLY_CODES.missing) {
      await this.store.getLiveCount(this.id, metric)
      ;[code, value] = await run()
    }
    if (code === LIVE_COUNTER_APPLY_CODES.missing) {
      return null
    }
    return { applied: code === LIVE_COUNTER_APPLY_CODES.applied, value }
  }

  /**
   * Best-effort change of a Redis-only counter: the scheduled `reconcile`
   * grounds it on its ledger, so a Redis failure is logged, never thrown.
   */
  private async changeLive(
    metric: QuotaMetric,
    op: LiveCounterOp,
    count: number,
  ): Promise<void> {
    if (count <= 0) {
      return
    }
    try {
      if ((await this.applyLive(metric, op, count)) === null) {
        logger.warn(
          { metric, op },
          "deployment-quota: live counter missing after cold seed; change ignored",
        )
      }
    } catch (err) {
      logger.warn(
        { err, metric, op },
        "deployment-quota: live counter change failed, the next sync reconciles it",
      )
    }
  }

  /**
   * Live count of `metric` for the current month, in one round trip: an
   * increment by 0 rolls a stale period counter to this month and returns the
   * value. When the script cannot answer (missing field after a cold seed, or
   * a Redis script error) it falls back to the stored count.
   */
  private async liveCount(metric: QuotaMetric): Promise<number> {
    try {
      const result = await this.applyLive(metric, LIVE_COUNTER_OPS.increment, 0)
      if (result) {
        return result.value
      }
    } catch (err) {
      logger.warn(
        { err, metric },
        "deployment-quota: live count script failed, reading the stored count",
      )
    }
    return await this.store.getLiveCount(this.id, metric)
  }

  /**
   * The stored usage with the license limits overlaid (gate = hard ceiling).
   * Limits apply only while the license is entitled (`valid`, `grace`); the
   * period is always the current UTC month. The overlaid row is never cached.
   */
  async getQuota(): Promise<QuotaRow | null> {
    if (!this.isEnabled()) {
      return null
    }
    const [stored, license] = await Promise.all([
      this.getStoredRow(),
      getLicense(),
    ])
    const ceilings = hardCeilingsOf(license)
    const period = utcMonthBounds(new Date())
    const quota: QuotaRow = {
      workspacesUsed: usedOf(stored, "workspaces"),
      channelsUsed: usedOf(stored, "channels"),
      teamMembersUsed: usedOf(stored, "teamMembers"),
      contactsUsed: usedOf(stored, "contacts"),
      macUsed: usedOf(stored, "mac"),
      botMessagesUsed: usedOf(stored, "botMessages"),
      monthlyBotMessagesUsed: usedOf(stored, "monthlyBotMessages"),
      subAccountsUsed: 0,
      workspacesLimit: null,
      channelsLimit: null,
      teamMembersLimit: null,
      contactsLimit: null,
      macLimit: null,
      botMessagesLimit: null,
      monthlyBotMessagesLimit: null,
      subAccountsLimit: null,
      periodStart: period.start,
      periodEnd: period.end,
    }
    for (const [metric, ceiling] of Object.entries(ceilings)) {
      quota[`${metric as LicenseQuotaMetric}Limit`] = ceiling ?? null
    }
    return quota
  }

  /**
   * Near-real-time usage per metric (Redis live counters, cold-seeded from
   * the row). The period marker is read in the same HMGET: while it names
   * another month, the period counters read as 0.
   */
  async getLiveUsage(): Promise<Record<DeploymentMetric, number> | null> {
    if (!this.isEnabled()) {
      return null
    }
    return await this.store.getLiveCounts(this.id)
  }

  async hasCapacity(metric: QuotaMetric): Promise<boolean> {
    if (!this.isEnabled()) {
      return true
    }
    const limit = await this.limitOf(metric)
    if (limit === null) {
      return true
    }
    return usedOf(await this.getStoredRow(), metric) < limit
  }

  async isLimitReached(metric: QuotaMetric): Promise<boolean> {
    if (!this.isEnabled()) {
      return false
    }
    const limit = await this.limitOf(metric)
    if (limit === null) {
      return false
    }
    return (await this.liveCount(metric)) >= limit
  }

  async getRemainingSlots(
    metric: QuotaMetric,
    preloadedQuota?: QuotaRow | null,
  ): Promise<number | null> {
    if (!this.isEnabled()) {
      return null
    }
    // A preloaded row already carries the overlaid hard ceiling.
    const limit =
      preloadedQuota === undefined
        ? await this.limitOf(metric)
        : readQuotaMetric(preloadedQuota, metric).limit
    if (limit === null) {
      return null
    }
    return Math.max(0, limit - (await this.liveCount(metric)))
  }

  /** Deployment-wide distinct team members; the scope is always the whole deployment. */
  async isTeamMemberLimitReached(
    _scope: TeamMemberScope,
    additionalCount = 1,
  ): Promise<boolean> {
    if (!this.isEnabled()) {
      return false
    }
    const limit = await this.limitOf("teamMembers")
    if (limit === null) {
      return false
    }
    const count = await deploymentQuotaRepository.countTeamMembers()
    return count + additionalCount > limit
  }

  async consume(metric: QuotaMetric): Promise<void> {
    await this.incrementBy(metric, 1)
  }

  async incrementBy(metric: QuotaMetric, count: number): Promise<void> {
    if (!this.isEnabled()) {
      return
    }
    if (REDIS_ONLY_METRICS.has(metric)) {
      await this.changeLive(metric, LIVE_COUNTER_OPS.increment, count)
      return
    }
    await this.store.consume(this.id, metric, count)
  }

  async releaseBy(metric: QuotaMetric, count: number): Promise<void> {
    if (!this.isEnabled()) {
      return
    }
    if (REDIS_ONLY_METRICS.has(metric)) {
      await this.changeLive(metric, LIVE_COUNTER_OPS.decrement, count)
      return
    }
    await this.store.release(this.id, metric, count)
  }

  async admit(
    metric: QuotaMetric,
    quota: QuotaRow | null,
  ): Promise<number | null> {
    const limit = readQuotaMetric(quota, metric).limit
    const result = await this.applyLive(
      metric,
      LIVE_COUNTER_OPS.admit,
      limit ?? -1,
    )
    if (!result) {
      throw new Error(
        `${DEPLOYMENT_QUOTA_LABEL}: live counter missing after cold seed for ${metric}`,
      )
    }
    return result.applied ? result.value : null
  }

  /**
   * Nothing to persist: admission is MAC-only, and MAC is a Redis-only
   * counter that `reconcile` grounds on its ledger.
   */
  commitAdmission(_metric: QuotaMetric): Promise<void> {
    return Promise.resolve()
  }

  async revokeAdmission(metric: QuotaMetric): Promise<void> {
    if (!this.isEnabled()) {
      return
    }
    await this.changeLive(metric, LIVE_COUNTER_OPS.decrement, 1)
  }

  /**
   * Re-grounds the row from its sources and records the reported usage of the
   * license for the month:
   * 1. a closing month left pending by an earlier failed record is retried;
   * 2. resources are counted from their tables, under their enforcement
   *    locks so a concurrent create is never overwritten by an older count;
   *    MAC and bot messages are read from their ledgers;
   * 3. when the stored month is not `periodStart`, the closing month is first
   *    recorded from the ledger sums of that month (never from Redis, which
   *    may already hold new-month usage) and the period counters reset. A
   *    failed record is kept pending (step 1) and does not hold the rollover;
   * 4. the row is upserted and the current month recorded (`GREATEST`).
   * Recording is skipped when no license id is readable.
   */
  async reconcile(input: {
    periodStart: Date
    periodEnd: Date
  }): Promise<{ rolledOver: boolean } | null> {
    if (!this.isEnabled()) {
      return null
    }
    await this.retryPendingClose()
    const { periodStart, periodEnd } = input
    const [macLedger, monthlyLedger, lifetimeLedger, existing, license] =
      await Promise.all([
        workspaceMacRepository.sumForPeriod(periodStart),
        workspaceBotMessageUsageRepository.sumForPeriod(periodStart),
        workspaceBotMessageUsageRepository.sumLifetime(),
        deploymentQuotaRepository.find(),
        getLicense(),
      ])
    const licenseId = license.licenseId
    const storedPeriod = existing?.periodStart ?? null
    const rolledOver = storedPeriod?.getTime() !== periodStart.getTime()

    if (rolledOver && storedPeriod && existing && licenseId) {
      await this.recordClosingPeriod(licenseId, existing, storedPeriod)
    } else if (rolledOver && storedPeriod && existing) {
      logger.warn(
        { periodStart: storedPeriod },
        "deployment-quota: no readable license id, so the closing month is not recorded",
      )
    }

    const live = await this.readLiveFigures({
      periodStart,
      rolledOver,
      macLedger,
      monthlyLedger,
      lifetimeLedger,
      existing,
    })
    const { client, liveKey } = live
    const { macUsed, monthlyBotMessagesUsed, botMessagesUsed, contactsUsed } =
      live

    // Only the count and its writes hold the enforcement locks: overwriting
    // the counted metrics is correct only while no create lands in between.
    const counts = await withMetricLocks(COUNTED_METRICS, async () => {
      const counted = await deploymentQuotaRepository.countResources(
        undefined,
        { statementTimeout: COUNT_STATEMENT_TIMEOUT },
      )
      await deploymentQuotaRepository.upsertUsage({
        ...counted,
        contactsUsed,
        macUsed,
        monthlyBotMessagesUsed,
        botMessagesUsed,
        periodStart,
        periodEnd,
      })
      // Inside the locks: a reader taking the lock next must not see the row
      // cached from before this write.
      await this.store.invalidate(this.id)
      await client.hset(
        liveKey,
        "workspaces",
        String(counted.workspacesUsed),
        "channels",
        String(counted.channelsUsed),
        "teamMembers",
        String(counted.teamMembersUsed),
      )
      return counted
    })

    await Promise.all([
      this.writeLivePeriod({ live }),
      licenseId
        ? this.recordPeriod(licenseId, periodStart, periodEnd, {
            workspacesPeak: counts.workspacesUsed,
            channelsPeak: counts.channelsUsed,
            teamMembersPeak: counts.teamMembersUsed,
            macUsed,
            monthlyBotMessagesUsed,
            botMessagesUsed,
          })
        : undefined,
    ])
    return { rolledOver }
  }

  /**
   * Reads the live Redis counters and merges them with the ledgers into the
   * figures `reconcile` writes. Usage counters only rise within a period: the
   * Redis-only live value can lead the ledger, never the other way.
   */
  private async readLiveFigures(input: {
    periodStart: Date
    rolledOver: boolean
    macLedger: number
    monthlyLedger: number
    lifetimeLedger: number
    existing: DeploymentQuotaModel | null
  }): Promise<LiveFigures> {
    const { periodStart, rolledOver, existing } = input
    const client = await cacheConnections.useExisting()
    const liveKey = this.store.liveKey(this.id)
    const periodIso = periodStart.toISOString()
    const [liveMac, liveMonthly, liveLifetime, liveContacts, livePeriod] =
      await client.hmget(
        liveKey,
        "mac",
        "monthlyBotMessages",
        "botMessages",
        "contacts",
        DEPLOYMENT_QUOTA_PERIOD_FIELD,
      )
    // A marker for another month means the period counters are last month's:
    // they read as 0 and are reset like a rollover. No marker (first run, or
    // a cold seed after a Redis flush) adopts the counters into this month.
    const livePeriodIsStale =
      livePeriod !== null &&
      livePeriod !== undefined &&
      livePeriod !== periodIso
    const resetPeriod = rolledOver || livePeriodIsStale
    const rising = (ledger: number, liveRaw: string | null, reset: boolean) =>
      reset ? ledger : Math.max(ledger, parseLiveCount(liveRaw) ?? 0)
    return {
      client,
      liveKey,
      periodIso,
      resetPeriod,
      hasPeriodMarker: livePeriod !== null && livePeriod !== undefined,
      macUsed: rising(input.macLedger, liveMac ?? null, resetPeriod),
      monthlyBotMessagesUsed: rising(
        input.monthlyLedger,
        liveMonthly ?? null,
        resetPeriod,
      ),
      botMessagesUsed: rising(
        input.lifetimeLedger,
        liveLifetime ?? null,
        false,
      ),
      // Contacts have no license limit and are not counted (too costly every
      // minute): the row keeps the live counter, or its own value without one.
      contactsUsed:
        parseLiveCount(liveContacts ?? null) ?? existing?.contactsUsed ?? 0,
    }
  }

  /**
   * Writes the period figures back to Redis, in this order: the new-month
   * reset (counters and marker in one HSET) or the marker seed, then the
   * raise-only pipeline.
   */
  private async writeLivePeriod(input: { live: LiveFigures }): Promise<void> {
    const { client, liveKey, periodIso, resetPeriod, hasPeriodMarker } =
      input.live
    const { macUsed, monthlyBotMessagesUsed, botMessagesUsed } = input.live
    // On a new month both period counters move with their marker in one
    // HSET, so a reader never sees one reset beside last month's other count.
    if (resetPeriod) {
      await client.hset(
        liveKey,
        "mac",
        String(macUsed),
        "monthlyBotMessages",
        String(monthlyBotMessagesUsed),
        DEPLOYMENT_QUOTA_PERIOD_FIELD,
        periodIso,
      )
    } else if (!hasPeriodMarker) {
      await client.hsetnx(liveKey, DEPLOYMENT_QUOTA_PERIOD_FIELD, periodIso)
    }
    // Raise-only, in one pipelined round trip: an increment landing after the
    // read is never lost. The period counters are raised only while the
    // marker is still this month's, so a concurrent rollover is never
    // overwritten.
    const periodGuard = {
      periodField: DEPLOYMENT_QUOTA_PERIOD_FIELD,
      periodIso,
    }
    await this.store.raiseMany(this.id, [
      ...(resetPeriod
        ? []
        : [
            { field: "mac", value: macUsed, ...periodGuard },
            {
              field: "monthlyBotMessages",
              value: monthlyBotMessagesUsed,
              ...periodGuard,
            },
          ]),
      { field: "botMessages", value: botMessagesUsed },
    ])
  }

  /**
   * D4: the closing month comes from its ledgers, not the live counters. A
   * failed write is kept pending in Redis for {@link retryPendingClose}, so
   * the rollover goes on. Throws only when it cannot be kept either: then
   * `reconcile` must not move the row on, or the closing month is lost.
   */
  private async recordClosingPeriod(
    licenseId: string,
    existing: DeploymentQuotaModel,
    storedPeriod: Date,
  ): Promise<void> {
    const [macUsed, monthlyBotMessagesUsed] = await Promise.all([
      workspaceMacRepository.sumForPeriod(storedPeriod),
      workspaceBotMessageUsageRepository.sumForPeriod(storedPeriod),
    ])
    const record = {
      licenseId,
      periodStart: storedPeriod,
      periodEnd: existing.periodEnd ?? utcMonthBounds(storedPeriod).end,
      figures: {
        workspacesPeak: existing.workspacesUsed,
        channelsPeak: existing.channelsUsed,
        teamMembersPeak: existing.teamMembersUsed,
        macUsed,
        monthlyBotMessagesUsed,
        botMessagesUsed: existing.botMessagesUsed,
      },
    }
    try {
      await deploymentQuotaRepository.recordPeriod(record)
      return
    } catch (err) {
      logger.warn(
        { err, licenseId, periodStart: storedPeriod },
        "deployment-quota: could not record the closing month; it is kept pending and retried by the next run",
      )
    }
    const pending: PendingClose = {
      licenseId,
      periodStart: record.periodStart.toISOString(),
      periodEnd: record.periodEnd.toISOString(),
      figures: record.figures,
    }
    try {
      const periodIso = pending.periodStart
      await distributedStore.put(
        pendingCloseKey(periodIso),
        pending,
        PENDING_CLOSE_TTL_SECONDS,
      )
      const index =
        (await distributedStore.get<string[]>(PENDING_CLOSE_INDEX_KEY)) ?? []
      if (!index.includes(periodIso)) {
        await distributedStore.put(
          PENDING_CLOSE_INDEX_KEY,
          [...index, periodIso],
          PENDING_CLOSE_TTL_SECONDS,
        )
      }
    } catch (err) {
      logger.error(
        { err, licenseId, periodStart: storedPeriod },
        "deployment-quota: could not keep the closing month pending; the rollover waits for the next run",
      )
      throw err
    }
  }

  /** Retries every closing month left by {@link recordClosingPeriod}. Never throws. */
  private async retryPendingClose(): Promise<void> {
    let index: string[]
    try {
      index =
        (await distributedStore.get<string[]>(PENDING_CLOSE_INDEX_KEY)) ?? []
    } catch (err) {
      logger.warn(
        { err },
        "deployment-quota: could not read the pending closing months",
      )
      return
    }
    const stillPending: string[] = []
    for (const periodIso of index) {
      if (!(await this.retryOnePendingClose(periodIso))) {
        stillPending.push(periodIso)
      }
    }
    if (stillPending.length === index.length) {
      return
    }
    try {
      if (stillPending.length === 0) {
        await distributedStore.delete(PENDING_CLOSE_INDEX_KEY)
      } else {
        await distributedStore.put(
          PENDING_CLOSE_INDEX_KEY,
          stillPending,
          PENDING_CLOSE_TTL_SECONDS,
        )
      }
    } catch (err) {
      logger.warn(
        { err },
        "deployment-quota: could not update the pending closing months",
      )
    }
  }

  /** Records one pending month; returns true when it is done (recorded or gone). */
  private async retryOnePendingClose(periodIso: string): Promise<boolean> {
    let pending: PendingClose | null
    try {
      pending = await distributedStore.get<PendingClose>(
        pendingCloseKey(periodIso),
      )
    } catch (err) {
      logger.warn(
        { err, periodStart: periodIso },
        "deployment-quota: could not read a pending closing month",
      )
      return false
    }
    if (!pending) {
      return true
    }
    try {
      await deploymentQuotaRepository.recordPeriod({
        licenseId: pending.licenseId,
        periodStart: new Date(pending.periodStart),
        periodEnd: new Date(pending.periodEnd),
        figures: pending.figures,
      })
      await distributedStore.delete(pendingCloseKey(periodIso))
      return true
    } catch (err) {
      logger.warn(
        { err, licenseId: pending.licenseId, periodStart: pending.periodStart },
        "deployment-quota: the pending closing month is still not recorded; the next run retries",
      )
      return false
    }
  }

  private async recordPeriod(
    licenseId: string,
    periodStart: Date,
    periodEnd: Date,
    figures: DeploymentUsagePeriodFigures,
  ): Promise<void> {
    try {
      await deploymentQuotaRepository.recordPeriod({
        licenseId,
        periodStart,
        periodEnd,
        figures,
      })
    } catch (err) {
      // The current month's record must never stop the quota sync; the next
      // run retries and `GREATEST` makes the retry safe.
      logger.warn(
        { err, licenseId, periodStart },
        "deployment-quota: could not record reported usage",
      )
    }
  }
}

export const deploymentQuotaService = new DeploymentQuotaService()
