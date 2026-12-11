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
  DEPLOYMENT_PERIOD_METRICS,
  DEPLOYMENT_QUOTA_ID,
  DEPLOYMENT_QUOTA_LABEL,
  DEPLOYMENT_QUOTA_PERIOD_FIELD,
  LIVE_COUNTER_APPLY_CODES,
  LIVE_COUNTER_APPLY_LUA,
  LIVE_COUNTER_OPS,
  type LiveCounterOp,
  ROLL_DEPLOYMENT_PERIOD_LUA,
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
import { userQuotaService } from "../../user-quota/service"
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

/**
 * A closing month whose record failed: kept in Redis so later syncs retry it
 * while the counters already moved on to the new month.
 */
const PENDING_CLOSE_KEY = "deployment-quota:pending-close"
const PENDING_CLOSE_TTL_SECONDS = 90 * 24 * 60 * 60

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

/** Runs `fn` holding the enforcement locks of `metrics`, taken in a fixed order. */
const withMetricLocks = <T>(
  metrics: readonly QuotaMetric[],
  fn: () => Promise<T>,
): Promise<T> =>
  metrics.reduceRight<() => Promise<T>>(
    (inner, metric) => () =>
      distributedLock.runExclusive({
        key: deploymentQuotaLockKey(metric),
        timeoutInSeconds: LOCK_TIMEOUT_SECONDS,
        fn: inner,
      }),
    fn,
  )()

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
        currentIso: () => currentPeriodStart().toISOString(),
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
    const license = await getLicense()
    if (!isLicenseEntitled(license.state)) {
      return null
    }
    return (
      resolveLicenseLimitsByMetric(license).find(
        (entry) => entry.metric === metric,
      )?.resolved?.hardCeiling ?? null
    )
  }

  /**
   * Moves the live hash to the current month first when its marker names
   * another one, so a period counter from last month is never read, admitted
   * against or raised. Resource metrics need no roll.
   */
  private async rollPeriod(metric: QuotaMetric): Promise<void> {
    if (!isPeriodMetric(metric)) {
      return
    }
    const client = await cacheConnections.useExisting()
    await client.eval(
      ROLL_DEPLOYMENT_PERIOD_LUA,
      1,
      this.store.liveKey(this.id),
      currentPeriodStart().toISOString(),
    )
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
    const periodIso = isPeriodMetric(metric)
      ? currentPeriodStart().toISOString()
      : ""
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

  /** Live count of `metric` for the current month. */
  private async liveCount(metric: QuotaMetric): Promise<number> {
    await this.rollPeriod(metric)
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
    const entitled = isLicenseEntitled(license.state)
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
    if (entitled) {
      for (const { metric, resolved } of resolveLicenseLimitsByMetric(
        license,
      )) {
        quota[`${metric}Limit` as `${LicenseQuotaMetric}Limit`] =
          resolved?.hardCeiling ?? null
      }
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

  async getRemainingSlots(metric: QuotaMetric): Promise<number | null> {
    if (!this.isEnabled()) {
      return null
    }
    const limit = await this.limitOf(metric)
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
    const count = await userQuotaService.countDistinctTeamMembersForDeployment()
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
    }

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
    // Usage counters only rise within a period: the Redis-only live value can
    // lead the ledger, never the other way. A reset starts from the ledger.
    const rising = (ledger: number, liveRaw: string | null, reset: boolean) =>
      reset ? ledger : Math.max(ledger, parseLiveCount(liveRaw) ?? 0)
    const macUsed = rising(macLedger, liveMac ?? null, resetPeriod)
    const monthlyBotMessagesUsed = rising(
      monthlyLedger,
      liveMonthly ?? null,
      resetPeriod,
    )
    const botMessagesUsed = rising(lifetimeLedger, liveLifetime ?? null, false)
    // Contacts have no license limit and are not counted (too costly every
    // minute): the row keeps the live counter, or its own value without one.
    const contactsUsed =
      parseLiveCount(liveContacts ?? null) ?? existing?.contactsUsed ?? 0

    // Only the count and its writes hold the enforcement locks: overwriting
    // the counted metrics is correct only while no create lands in between.
    const counts = await withMetricLocks(COUNTED_METRICS, async () => {
      const counted = await deploymentQuotaRepository.countResources()
      await deploymentQuotaRepository.upsertUsage({
        ...counted,
        contactsUsed,
        macUsed,
        monthlyBotMessagesUsed,
        botMessagesUsed,
        periodStart,
        periodEnd,
      })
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
    } else if (livePeriod === null || livePeriod === undefined) {
      await client.hsetnx(liveKey, DEPLOYMENT_QUOTA_PERIOD_FIELD, periodIso)
    }
    // Raise-only, in one pipelined round trip: an increment landing after the
    // read above is never lost. The period counters are raised only while
    // the marker is still this month's, so a concurrent rollover is never
    // overwritten. The current month's record is independent of Redis, so it
    // runs alongside.
    const periodGuard = {
      periodField: DEPLOYMENT_QUOTA_PERIOD_FIELD,
      periodIso,
    }
    await Promise.all([
      this.store.raiseMany(this.id, [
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
      ]),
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
    await this.store.invalidate(this.id)
    return { rolledOver }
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
      await distributedStore.put(
        PENDING_CLOSE_KEY,
        pending,
        PENDING_CLOSE_TTL_SECONDS,
      )
    } catch (err) {
      logger.error(
        { err, licenseId, periodStart: storedPeriod },
        "deployment-quota: could not keep the closing month pending; the rollover waits for the next run",
      )
      throw err
    }
  }

  /** Retries a closing month left by {@link recordClosingPeriod}. Never throws. */
  private async retryPendingClose(): Promise<void> {
    let pending: PendingClose | null
    try {
      pending = await distributedStore.get<PendingClose>(PENDING_CLOSE_KEY)
    } catch (err) {
      logger.warn(
        { err },
        "deployment-quota: could not read a pending closing month",
      )
      return
    }
    if (!pending) {
      return
    }
    try {
      await deploymentQuotaRepository.recordPeriod({
        licenseId: pending.licenseId,
        periodStart: new Date(pending.periodStart),
        periodEnd: new Date(pending.periodEnd),
        figures: pending.figures,
      })
      await distributedStore.delete(PENDING_CLOSE_KEY)
    } catch (err) {
      logger.warn(
        { err, licenseId: pending.licenseId, periodStart: pending.periodStart },
        "deployment-quota: the pending closing month is still not recorded; the next run retries",
      )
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
