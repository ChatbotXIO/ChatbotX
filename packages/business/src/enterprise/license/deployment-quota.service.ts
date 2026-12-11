import { utcMonthBounds } from "@chatbotx.io/analytics/mac-period"
import {
  type DeploymentUsagePeriodFigures,
  deploymentQuotaRepository,
} from "@chatbotx.io/database/repositories/deployment-quota"
import { workspaceBotMessageUsageRepository } from "@chatbotx.io/database/repositories/workspace-bot-message-usage"
import { workspaceMacRepository } from "@chatbotx.io/database/repositories/workspace-mac"
import { deploymentQuotaModel } from "@chatbotx.io/database/schema"
import type { DeploymentQuotaModel } from "@chatbotx.io/database/types"
import { cacheConnections } from "@chatbotx.io/redis"
import { DEPLOYMENT_QUOTA_ID, DEPLOYMENT_QUOTA_LABEL } from "@chatbotx.io/utils"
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
 * grounds the DB columns on a schedule. `contacts` has no license limit and
 * `reconcile` overwrites it from a count, so it needs no write-through.
 */
const REDIS_ONLY_METRICS: ReadonlySet<QuotaMetric> = new Set([
  "contacts",
  "mac",
  "botMessages",
  "monthlyBotMessages",
])

/**
 * Live-hash marker naming the UTC month the period counters (`mac`,
 * `monthlyBotMessages`) belong to, so a counter left from last month is never
 * read or raised as this month's.
 */
const LIVE_PERIOD_FIELD = "periodStart"

const usedOf = (
  row: DeploymentQuotaModel | null,
  metric: QuotaMetric,
): number =>
  row && metric !== "subAccounts"
    ? row[`${metric}Used` as `${DeploymentMetric}Used`]
    : 0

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

  /** Near-real-time usage per metric (Redis live counters, cold-seeded from the row). */
  async getLiveUsage(): Promise<Record<DeploymentMetric, number> | null> {
    if (!this.isEnabled()) {
      return null
    }
    return await this.store.getLiveCounts(this.id)
  }

  async hasCapacity(metric: QuotaMetric): Promise<boolean> {
    const { limit, used } = readQuotaMetric(await this.getQuota(), metric)
    return limit === null || used < limit
  }

  async isLimitReached(metric: QuotaMetric): Promise<boolean> {
    const quota = await this.getQuota()
    const { limit } = readQuotaMetric(quota, metric)
    if (limit === null) {
      return false
    }
    return (await this.store.getLiveCount(this.id, metric)) >= limit
  }

  async getRemainingSlots(metric: QuotaMetric): Promise<number | null> {
    const { limit } = readQuotaMetric(await this.getQuota(), metric)
    if (limit === null) {
      return null
    }
    const live = await this.store.getLiveCount(this.id, metric)
    return Math.max(0, limit - live)
  }

  /** Deployment-wide distinct team members; the scope is always the whole deployment. */
  async isTeamMemberLimitReached(
    _scope: TeamMemberScope,
    additionalCount = 1,
  ): Promise<boolean> {
    const { limit } = readQuotaMetric(await this.getQuota(), "teamMembers")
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
      await this.store.incrementBy(this.id, metric, count)
      return
    }
    await this.store.consume(this.id, metric, count)
  }

  async releaseBy(metric: QuotaMetric, count: number): Promise<void> {
    if (!this.isEnabled()) {
      return
    }
    if (REDIS_ONLY_METRICS.has(metric)) {
      await this.store.decrementBy(this.id, metric, count)
      return
    }
    await this.store.release(this.id, metric, count)
  }

  admit(metric: QuotaMetric, quota: QuotaRow | null): Promise<number | null> {
    return this.store.admit(
      this.id,
      metric,
      readQuotaMetric(quota, metric).limit,
    )
  }

  async commitAdmission(metric: QuotaMetric): Promise<void> {
    if (!this.isEnabled() || REDIS_ONLY_METRICS.has(metric)) {
      return
    }
    await this.store.upsertMetricBy(this.id, metric, 1)
    await this.store.invalidate(this.id)
  }

  async revokeAdmission(metric: QuotaMetric): Promise<void> {
    if (!this.isEnabled()) {
      return
    }
    await this.store.decrementBy(this.id, metric, 1)
  }

  /**
   * Re-grounds the row from its sources and records the reported usage of the
   * license for the month:
   * 1. resources are counted from their tables; MAC and bot messages are read
   *    from their ledgers;
   * 2. when the stored month is not `periodStart`, the closing month is first
   *    recorded from the ledger sums of that month (never from Redis, which
   *    may already hold new-month usage) and the period counters reset;
   * 3. the row is upserted and the current month recorded (`GREATEST`).
   * Recording is skipped when no license id is readable. A failed closing
   * record aborts the run before the row moves to the new month, so the next
   * run retries it.
   */
  async reconcile(input: {
    periodStart: Date
    periodEnd: Date
  }): Promise<{ rolledOver: boolean } | null> {
    if (!this.isEnabled()) {
      return null
    }
    const { periodStart, periodEnd } = input
    const [
      counts,
      macLedger,
      monthlyLedger,
      lifetimeLedger,
      existing,
      license,
    ] = await Promise.all([
      userQuotaService.countDeploymentUsage(),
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
    const [liveMac, liveMonthly, liveLifetime, livePeriod] = await client.hmget(
      liveKey,
      "mac",
      "monthlyBotMessages",
      "botMessages",
      LIVE_PERIOD_FIELD,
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

    await deploymentQuotaRepository.upsertUsage({
      ...counts,
      macUsed,
      monthlyBotMessagesUsed,
      botMessagesUsed,
      periodStart,
      periodEnd,
    })

    // One MULTI: the assigned resource metrics (a plain overwrite is
    // correct) and, on a new month, both period counters with their marker,
    // so a reader never sees one reset beside last month's other count.
    const tx = client
      .multi()
      .hset(
        liveKey,
        "contacts",
        String(counts.contactsUsed),
        "workspaces",
        String(counts.workspacesUsed),
        "channels",
        String(counts.channelsUsed),
        "teamMembers",
        String(counts.teamMembersUsed),
      )
    if (resetPeriod) {
      tx.hset(
        liveKey,
        "mac",
        String(macUsed),
        "monthlyBotMessages",
        String(monthlyBotMessagesUsed),
        LIVE_PERIOD_FIELD,
        periodIso,
      )
    } else if (livePeriod === null || livePeriod === undefined) {
      tx.hsetnx(liveKey, LIVE_PERIOD_FIELD, periodIso)
    }
    await tx.exec()
    // Raise-only: an increment landing after the read above is never lost.
    // The period counters are raised only while the marker is still this
    // month's, so a concurrent rollover is never overwritten. The current
    // month's record is independent of Redis, so it runs alongside.
    const periodGuard = { periodField: LIVE_PERIOD_FIELD, periodIso }
    await Promise.all([
      resetPeriod
        ? undefined
        : this.store.raise(this.id, {
            field: "mac",
            value: macUsed,
            ...periodGuard,
          }),
      resetPeriod
        ? undefined
        : this.store.raise(this.id, {
            field: "monthlyBotMessages",
            value: monthlyBotMessagesUsed,
            ...periodGuard,
          }),
      this.store.raise(this.id, {
        field: "botMessages",
        value: botMessagesUsed,
      }),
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
   * D4: the closing month comes from its ledgers, not the live counters.
   * Throws on failure: `reconcile` must not move the row to the new month
   * (it would lose the closing month's stored period) until this succeeds.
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
    try {
      await deploymentQuotaRepository.recordPeriod({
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
      })
    } catch (err) {
      logger.error(
        { err, licenseId, periodStart: storedPeriod },
        "deployment-quota: could not record the closing month; the rollover waits for the next run",
      )
      throw err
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
