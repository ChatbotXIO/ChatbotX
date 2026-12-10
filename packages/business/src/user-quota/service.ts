import {
  and,
  count,
  countDistinct,
  db,
  eq,
  inArray,
  type SQL,
  sql,
} from "@chatbotx.io/database/client"
import {
  ACTIVE_CONNECTION_STATUSES,
  planStatuses,
} from "@chatbotx.io/database/partials"
import { tenantRepository } from "@chatbotx.io/database/repositories/tenant"
import { poolWorkspaceScope } from "@chatbotx.io/database/repositories/workspace"
import { workspaceBotMessageUsageRepository } from "@chatbotx.io/database/repositories/workspace-bot-message-usage"
import { workspaceMacRepository } from "@chatbotx.io/database/repositories/workspace-mac"
import {
  connectionModel,
  contactModel,
  ROOT_TENANT_ID,
  userQuotaModel,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import type { UserQuotaModel } from "@chatbotx.io/database/types"
import { cacheConnections, distributedStore } from "@chatbotx.io/redis"
import { USER_QUOTA_LABEL } from "@chatbotx.io/utils"
import { BaseService } from "../base.service"
import {
  DEPLOYMENT_REDIS_ONLY_METRICS,
  isDeploymentPoolUser,
  overlayLicenseLimits,
} from "../enterprise/license/deployment-pool"
import { isCloud } from "../keys"
import { logger } from "../logger"
import {
  LiveCounterStore,
  type QuotaMetric,
} from "../quota-shared/live-counter-store"

export type { QuotaMetric } from "../quota-shared/live-counter-store"

/**
 * Cross-repo contract key (read-only here). The enterprise billing layer writes
 * the platform default plan's entitlements to this key; cloud sign-up uses it
 * to stamp the initial bootstrap row. Reseller tenants read only their
 * per-tenant variant `entitlements:default-plan:{tenantId}`. Absent snapshots
 * in pure OSS installs still mean no overlay fallback (unlimited), preserving
 * prior behavior.
 */
const DEFAULT_PLAN_ENTITLEMENT_KEY = "entitlements:default-plan"

/** Which workspaces a team-member count covers. `pool` = a reseller owner's tenant plus the root workspaces they own. */
export type TeamMemberScope =
  | { ownerId: string }
  | { tenantId: string }
  | { pool: { ownerId: string; tenantId: string } }
  /** Every workspace on the deployment (enterprise license pool). */
  | { deployment: true }

// Last-resort fallback used only when the default-plan snapshot is unreadable
// (cold/flushed Redis). A 1-day `trial` keeps the user signed in but every
// limit is `0`, so they cannot create anything until the authoritative
// quota-worker re-anchors the row — a deliberate fail-closed-on-capacity stance
// for the snapshot-absent window (the user can log in, but not act).
const BOOTSTRAP_TRIAL_FALLBACK = {
  planName: "Trial",
  trialDays: 1,
  workspacesLimit: 0,
  macLimit: 0,
  channelsLimit: 0,
  teamMembersLimit: 0,
  // null = unlimited (schema: "null = unlimited for backwards compat"). A 0 would
  // lock a reseller out of creating sub-accounts until the billing worker syncs.
  subAccountsLimit: null,
  contactsLimit: 0,
  botMessagesLimit: 0,
  monthlyBotMessagesLimit: 0,
} as const

/**
 * Raises one live counter to `ARGV[4]` only when it is behind. A non-empty
 * `ARGV[1]` names a period marker field that must equal `ARGV[2]` first, so a
 * counter that already rolled to another period is never touched. Atomic, so
 * an `HINCRBY` cannot be lost between a separate HGET and HSET.
 */
const RAISE_LIVE_COUNTER_LUA = `
if ARGV[1] ~= "" then
  local storedPeriod = redis.call("HGET", KEYS[1], ARGV[1])
  if storedPeriod ~= ARGV[2] then
    return 0
  end
end

local currentValue = tonumber(redis.call("HGET", KEYS[1], ARGV[3]))
local nextValue = tonumber(ARGV[4])
if not currentValue or nextValue > currentValue then
  redis.call("HSET", KEYS[1], ARGV[3], ARGV[4])
  return 1
end

return 0
`

interface DefaultPlanSnapshot {
  botMessagesLimit: number | null
  channelsLimit: number | null
  contactsLimit: number | null
  customAppCredentials?: boolean
  macLimit: number | null
  monthlyBotMessagesLimit: number | null
  planName: string
  saasMode: boolean
  ssoSaml: boolean
  subAccountsLimit: number | null
  teamMembersLimit: number | null
  trialDays: number
  whiteLabel: boolean
  workspacesLimit: number | null
}

type BootstrapPlanSnapshot = Pick<
  DefaultPlanSnapshot,
  | "channelsLimit"
  | "botMessagesLimit"
  | "monthlyBotMessagesLimit"
  | "contactsLimit"
  | "macLimit"
  | "planName"
  | "subAccountsLimit"
  | "teamMembersLimit"
  | "trialDays"
  | "workspacesLimit"
>

/**
 * Result of evaluating whether a user may access the app. `blocked` is the only
 * field the gate needs; the rest drive the "trial ended / X days left" UI.
 *  - status mirrors UserQuota.planStatus (active|past_due|trial|expired).
 *  - a user with no quota row at all (pure OSS install) is never blocked.
 *  - `reason` discriminates WHY `blocked` is true, so the UI can show the
 *    right paywall copy ("plan inactive" vs "monthly active contact limit
 *    reached") instead of a single generic message. `null` when not blocked.
 */
export interface AccessState {
  blocked: boolean
  planName: string | null
  reason: "status" | "mac" | null
  status: string | null
  trialEndsAt: Date | null
}

class UserQuotaService extends BaseService {
  /** Shared Redis-counter + row-cache + upsert mechanics (per-user scope). */
  private readonly store = new LiveCounterStore<UserQuotaModel>({
    label: USER_QUOTA_LABEL,
    table: userQuotaModel,
    idColumn: userQuotaModel.userId,
    idKey: "userId",
    usedColumns: {
      workspaces: userQuotaModel.workspacesUsed,
      channels: userQuotaModel.channelsUsed,
      teamMembers: userQuotaModel.teamMembersUsed,
      subAccounts: userQuotaModel.subAccountsUsed,
      contacts: userQuotaModel.contactsUsed,
      mac: userQuotaModel.macUsed,
      botMessages: userQuotaModel.botMessagesUsed,
      monthlyBotMessages: userQuotaModel.monthlyBotMessagesUsed,
    },
    getUsed: (quota, metric) => this.getUsedValue(quota, metric),
    fetchRow: (userId) =>
      db.query.userQuotaModel
        .findFirst({ where: { userId } })
        .then((row) => row ?? null),
  })

  private getUsedValue(
    quota: UserQuotaModel | null,
    metric: QuotaMetric,
  ): number {
    if (!quota) {
      return 0
    }
    switch (metric) {
      case "contacts":
        return quota.contactsUsed
      case "workspaces":
        return quota.workspacesUsed
      case "channels":
        return quota.channelsUsed
      case "teamMembers":
        return quota.teamMembersUsed
      case "subAccounts":
        return quota.subAccountsUsed
      case "mac":
        return quota.macUsed
      case "botMessages":
        return quota.botMessagesUsed
      case "monthlyBotMessages":
        return quota.monthlyBotMessagesUsed
      default:
        return 0
    }
  }

  /** Invalidate the cached quota row (used by the reconcile worker after a sync). */
  async invalidate(userId: string): Promise<void> {
    await this.store.invalidate(userId)
  }

  /**
   * Drop the live counters and cached row for a user that no longer exists, so
   * the quota reconcile job stops walking a stale live key (its `UserQuota` row
   * is already gone via `ON DELETE CASCADE`). Safe to call from a future user
   * delete flow too.
   */
  async clearLiveCounters(userId: string): Promise<void> {
    await this.store.clearLive(userId)
  }

  /**
   * Whether `metric` at `userId` is a deployment-pool counter that lives in
   * Redis only (see `DEPLOYMENT_REDIS_ONLY_METRICS`).
   */
  private async isRedisOnly(
    userId: string,
    metric: QuotaMetric,
  ): Promise<boolean> {
    return (
      DEPLOYMENT_REDIS_ONLY_METRICS.has(metric) &&
      (await isDeploymentPoolUser(userId))
    )
  }

  /**
   * The enterprise deployment pool: the stored row holds only usage/period
   * columns; limits are overlaid from the signed license on every read (gate =
   * hard ceiling) and the overlaid row is never cached or persisted, so tampering
   * with limit columns in the DB or Redis cannot raise a limit.
   */
  private async getDeploymentPoolQuota(
    userId: string,
  ): Promise<UserQuotaModel | null> {
    let stored = await this.store.getCachedRow(userId)
    if (!stored) {
      stored =
        (await db.query.userQuotaModel.findFirst({ where: { userId } })) ?? null
      if (stored) {
        await this.store.putCachedRow(userId, stored)
      }
    }
    return overlayLicenseLimits(stored, userId)
  }

  async getForUser(userId: string): Promise<UserQuotaModel | null> {
    if (await isDeploymentPoolUser(userId)) {
      return this.getDeploymentPoolQuota(userId)
    }

    const cached = await this.store.getCachedRow(userId)
    if (cached) {
      return cached
    }

    const quota = await db.query.userQuotaModel.findFirst({ where: { userId } })

    // Free tier = no row, or a usage-only row the billing layer never synced
    // (planStatus null). Overlay the platform default-plan limits published by
    // the enterprise layer so free limits are enforced. Without a published
    // default (pure OSS install) this is a no-op → prior unlimited behavior.
    if (!quota || quota.planStatus === null) {
      const effective = await this.applyDefaultPlan(userId, quota ?? null)
      if (effective) {
        await this.store.putCachedRow(userId, effective)
        return effective
      }
    }

    if (quota) {
      await this.store.putCachedRow(userId, quota)
      return quota
    }
    return null
  }

  async getPlanIdentity(
    userId: string,
  ): Promise<{ isOnTrial: boolean; planName: string | null }> {
    const quota = await db.query.userQuotaModel.findFirst({
      where: { userId },
      columns: { planStatus: true, planName: true },
    })
    return {
      isOnTrial: quota?.planStatus === planStatuses.enum.trial,
      planName: quota?.planName ?? null,
    }
  }

  private async readDefaultPlanSnapshot(
    tenantId?: string | null,
  ): Promise<DefaultPlanSnapshot | null> {
    try {
      if (tenantId && tenantId !== ROOT_TENANT_ID) {
        return await distributedStore.get<DefaultPlanSnapshot>(
          `${DEFAULT_PLAN_ENTITLEMENT_KEY}:${tenantId}`,
        )
      }
      return await distributedStore.get<DefaultPlanSnapshot>(
        DEFAULT_PLAN_ENTITLEMENT_KEY,
      )
    } catch (err) {
      logger.warn({ err }, "user-quota: default-plan snapshot read failed")
      return null
    }
  }

  /**
   * Whether the tenant's owner has published a default plan. Unlike
   * `readDefaultPlanSnapshot` this does NOT swallow store errors: a Redis outage
   * must surface as a 5xx, not as a misleading "no default plan" rejection.
   */
  async hasTenantDefaultPlan(tenantId: string): Promise<boolean> {
    const snapshot = await distributedStore.get<DefaultPlanSnapshot>(
      tenantId === ROOT_TENANT_ID
        ? DEFAULT_PLAN_ENTITLEMENT_KEY
        : `${DEFAULT_PLAN_ENTITLEMENT_KEY}:${tenantId}`,
    )
    return snapshot !== null && snapshot !== undefined
  }

  /**
   * Stamp a real cloud sign-up quota row before the private quota-worker runs.
   * Idempotent by `UserQuota.userId`; the worker remains authoritative and may
   * overwrite this bootstrap row on its next `publishEntitlements` sync.
   * Surfaces failures to the caller — the sign-up hook swallows them so a stamp
   * failure never blocks sign-up; the worker re-anchors the row regardless.
   */
  async ensureBootstrapPlan(input: {
    tenantId?: string | null
    userId: string
  }): Promise<void> {
    if (!isCloud()) {
      return
    }

    const { tenantId, userId } = input

    const snapshot: BootstrapPlanSnapshot =
      (await this.readDefaultPlanSnapshot(tenantId)) ?? BOOTSTRAP_TRIAL_FALLBACK
    const now = new Date()
    // Distinguish a malformed snapshot (NaN → 1-day lockdown) from an
    // explicit `0`/negative trial length (a free-forever default plan →
    // `active`, never expires). Only the malformed case falls back.
    const rawTrialDays = Number(snapshot.trialDays)
    const trialDays = Number.isFinite(rawTrialDays)
      ? Math.max(0, rawTrialDays)
      : BOOTSTRAP_TRIAL_FALLBACK.trialDays
    const isTrial = trialDays > 0
    const periodEnd = isTrial
      ? new Date(now.getTime() + trialDays * 24 * 60 * 60 * 1000)
      : null

    const inserted = await db
      .insert(userQuotaModel)
      .values({
        userId,
        contactsLimit: snapshot.contactsLimit,
        workspacesLimit: snapshot.workspacesLimit,
        channelsLimit: snapshot.channelsLimit,
        teamMembersLimit: snapshot.teamMembersLimit,
        // Only a tenant owner's row is ever consumed against; customers stay unlimited.
        subAccountsLimit:
          tenantId && tenantId !== ROOT_TENANT_ID
            ? null
            : (snapshot.subAccountsLimit ?? null),
        macLimit: snapshot.macLimit,
        botMessagesLimit: snapshot.botMessagesLimit,
        // Additive cross-repo field: an older snapshot omits it, which is
        // deliberately unlimited (fail-open), never an implicit zero cap.
        monthlyBotMessagesLimit: snapshot.monthlyBotMessagesLimit ?? null,
        whiteLabel: false,
        ssoSaml: false,
        saasMode: false,
        customAppCredentials: false,
        planName: snapshot.planName,
        planStatus: isTrial
          ? planStatuses.enum.trial
          : planStatuses.enum.active,
        periodStart: now,
        periodEnd,
        syncedAt: now,
      })
      .onConflictDoNothing({ target: userQuotaModel.userId })
      .returning({ userId: userQuotaModel.userId })

    // Only bust the cache when we actually wrote a row. On a no-op conflict
    // (hook retry, re-signup, or the worker winning the race) there is
    // nothing new to invalidate — and skipping it preserves any freshly
    // cached authoritative row the worker just wrote.
    if (inserted.length > 0) {
      await this.store.invalidate(userId)
    }
  }

  /**
   * Read the default-plan snapshot that governs this user, resolved by tenant. A
   * sub-account (non-root `tenantId`) reads only its reseller's per-tenant
   * snapshot `entitlements:default-plan:{tenantId}`; root-tenant users read the
   * global key directly. Returns null on Redis failure or when nothing is published
   * (pure OSS install) — the caller then leaves the user unconstrained.
   */
  private async resolveDefaultPlanSnapshot(userId: string): Promise<{
    snapshot: DefaultPlanSnapshot
    tenantId: string | null
  } | null> {
    let tenantId: string | null = null
    try {
      const user = await db.query.userModel.findFirst({
        where: { id: userId },
        columns: { tenantId: true },
      })
      tenantId = user?.tenantId ?? null
    } catch (err) {
      logger.warn(
        { err, userId },
        "user-quota: tenant lookup for default-plan failed",
      )
      return null
    }

    // Self-guarded (logs + returns null on its own Redis failure).
    const snapshot = await this.readDefaultPlanSnapshot(tenantId)
    return snapshot ? { snapshot, tenantId } : null
  }

  /**
   * Overlay the shared default-plan entitlement snapshot onto a free-tier user.
   * Fills only unset (null) limit fields and the plan identity, preserving any
   * existing usage counters. Returns null when no default plan is published.
   */
  private async applyDefaultPlan(
    userId: string,
    quota: UserQuotaModel | null,
  ): Promise<UserQuotaModel | null> {
    // Default-plan snapshots are a cloud concept. Off-cloud, a shared or
    // stale Redis carrying `entitlements:default-plan` must never impose
    // cloud limits on a self-hosted install.
    if (!isCloud()) {
      return null
    }

    const resolved = await this.resolveDefaultPlanSnapshot(userId)
    if (!resolved) {
      return null
    }
    const { snapshot, tenantId } = resolved
    const isCustomerTenant = Boolean(tenantId) && tenantId !== ROOT_TENANT_ID

    const now = new Date()
    const base: UserQuotaModel = quota ?? {
      id: "",
      createdAt: now,
      updatedAt: now,
      userId,
      contactsLimit: null,
      contactsUsed: 0,
      workspacesLimit: null,
      workspacesUsed: 0,
      channelsLimit: null,
      channelsUsed: 0,
      teamMembersLimit: null,
      teamMembersUsed: 0,
      subAccountsLimit: null,
      subAccountsUsed: 0,
      macLimit: null,
      macUsed: 0,
      botMessagesLimit: null,
      botMessagesUsed: 0,
      monthlyBotMessagesLimit: null,
      monthlyBotMessagesUsed: 0,
      monthlyBotMessagesPeriodStart: null,
      botMessagesTopUpGranted: 0,
      whiteLabel: false,
      ssoSaml: false,
      saasMode: false,
      customAppCredentials: false,
      planName: null,
      planStatus: null,
      selectedTrialPlanId: null,
      periodStart: null,
      periodEnd: null,
      channelsTornDownAt: null,
      syncedAt: now,
    }

    return {
      ...base,
      contactsLimit: base.contactsLimit ?? snapshot.contactsLimit,
      workspacesLimit: base.workspacesLimit ?? snapshot.workspacesLimit,
      channelsLimit: base.channelsLimit ?? snapshot.channelsLimit,
      botMessagesLimit: base.botMessagesLimit ?? snapshot.botMessagesLimit,
      monthlyBotMessagesLimit:
        base.monthlyBotMessagesLimit ??
        snapshot.monthlyBotMessagesLimit ??
        null,
      teamMembersLimit: base.teamMembersLimit ?? snapshot.teamMembersLimit,
      // Only a tenant owner's row is consumed against; customer rows stay unlimited.
      subAccountsLimit: isCustomerTenant
        ? base.subAccountsLimit
        : (base.subAccountsLimit ?? snapshot.subAccountsLimit ?? null),
      // Monthly-active-contacts cap (`Plan.limits.monthlyActiveContacts`) maps to
      // `macLimit`, NOT `contactsLimit`; without this the free-tier overlay would
      // leave macLimit null (unlimited MAC) even when the default plan caps it.
      macLimit: base.macLimit ?? snapshot.macLimit,
      whiteLabel: base.whiteLabel || snapshot.whiteLabel,
      ssoSaml: base.ssoSaml || snapshot.ssoSaml,
      saasMode: base.saasMode || snapshot.saasMode,
      customAppCredentials:
        base.customAppCredentials || snapshot.customAppCredentials === true,
      planName: base.planName ?? snapshot.planName,
      // Secondary fail-open fallback: normally cloud sign-up stamps a real
      // bootstrap row first. If that stamp failed, or for legacy usage-only rows,
      // the overlay still avoids blocking while the worker writes real status.
      planStatus: base.planStatus ?? planStatuses.enum.active,
    }
  }

  /**
   * Whether the user may access the app, based on the entitlement snapshot.
   * Allow-list: only `active` and a non-expired `trial` may send/receive.
   * `past_due`, `expired`, an expired `trial`, and any unrecognized status are
   * blocked (`reason: "status"`). On top of the status check, this async
   * variant also OR-in the **live** MAC count (`reason: "mac"`) — the live
   * Redis counter is authoritative and can be ahead of the DB `macUsed`
   * column (see {@link getAccessStateFromQuota} for the pure/DB-only variant).
   */
  async getAccessState(userId: string): Promise<AccessState> {
    const quota = await this.getForUser(userId)
    const state = this.getAccessStateFromQuota(quota)
    if (state.blocked) {
      return state
    }

    const macLimitReached = await this.isLimitReached(userId, "mac")
    if (macLimitReached) {
      return { ...state, blocked: true, reason: "mac" }
    }

    return state
  }

  /**
   * Pure derivation of {@link AccessState} from an already-fetched quota row.
   * Use this when the caller has already loaded the quota (e.g. an RSC that also
   * renders usage bars) to avoid a redundant `getForUser` round-trip.
   *
   * Allow-list: only `active` and a non-expired `trial` are allowed; every
   * other status (`past_due`, `expired`, expired `trial`, unknown) is blocked
   * with `reason: "status"`. A user with no quota row at all (pure OSS
   * install / pre-bootstrap) is never blocked.
   *
   * Also blocks when the DB `macUsed` column has already reached `macLimit`
   * (`reason: "mac"`) — a conservative fallback for synchronous/RSC callers
   * that only have this row; it can lag the live Redis count, which
   * {@link getAccessState} checks authoritatively.
   */
  getAccessStateFromQuota(quota: UserQuotaModel | null): AccessState {
    if (!quota) {
      return {
        blocked: false,
        status: null,
        planName: null,
        trialEndsAt: null,
        reason: null,
      }
    }

    const trialExpired =
      quota.planStatus === planStatuses.enum.trial &&
      quota.periodEnd !== null &&
      new Date(quota.periodEnd).getTime() <= Date.now()
    const trialActive =
      quota.planStatus === planStatuses.enum.trial && !trialExpired
    const statusAllowed =
      quota.planStatus === planStatuses.enum.active || trialActive
    const macLimitReached =
      quota.macLimit !== null && quota.macUsed >= quota.macLimit

    const blocked = !statusAllowed || macLimitReached
    let reason: AccessState["reason"] = null
    if (!statusAllowed) {
      reason = "status"
    } else if (macLimitReached) {
      reason = "mac"
    }

    return {
      blocked,
      status: quota.planStatus,
      planName: quota.planName,
      trialEndsAt:
        quota.planStatus === planStatuses.enum.trial ? quota.periodEnd : null,
      reason,
    }
  }

  async listDueExpiredTrials(params: {
    cutoff: Date
    cursor?: string
    limit: number
  }): Promise<{ userIds: string[]; nextCursor?: string }> {
    const rows = await db.query.userQuotaModel.findMany({
      where: {
        planStatus: planStatuses.enum.trial,
        periodEnd: { isNotNull: true, lte: params.cutoff },
        channelsTornDownAt: { isNull: true },
        ...(params.cursor ? { userId: { gt: params.cursor } } : {}),
      },
      columns: { userId: true },
      orderBy: { userId: "asc" },
      limit: params.limit,
    })

    return {
      userIds: rows.map((row) => row.userId),
      nextCursor:
        rows.length === params.limit ? rows.at(-1)?.userId : undefined,
    }
  }

  async markChannelsTornDown(userId: string): Promise<void> {
    await db
      .update(userQuotaModel)
      .set({ channelsTornDownAt: new Date() })
      .where(eq(userQuotaModel.userId, userId))
  }

  /**
   * Tear down the white-label / enterprise entitlement flags on a reseller's
   * quota row when they downgrade to a non-white-label plan. Flips the flags
   * only — the new plan's numeric limit columns are (re)written separately by
   * the billing layer (`publishEntitlements`); nulling them here would mean
   * unlimited, the opposite of a downgrade. Busts the cache so enforcement
   * reads the new flags immediately. No-op if the row does not exist.
   */
  async clearWhiteLabelEntitlements(userId: string): Promise<void> {
    await db
      .update(userQuotaModel)
      .set({
        whiteLabel: false,
        ssoSaml: false,
        saasMode: false,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(eq(userQuotaModel.userId, userId))
    await this.store.invalidate(userId)
  }

  /**
   * Whether the user's *stored* quota row carries a purchased white-label
   * entitlement. Reads the raw column directly — NOT `getForUser()` — because
   * that method overlays the platform default-plan snapshot, which can OR-in
   * `whiteLabel`; a default-plan flag must never be mistaken for a purchased
   * reseller plan when deciding whether to provision a tenant. No row → false.
   */
  async hasWhiteLabelEntitlement(userId: string): Promise<boolean> {
    const quota = await db.query.userQuotaModel.findFirst({
      where: { userId },
      columns: { whiteLabel: true },
    })
    return quota?.whiteLabel === true
  }

  /**
   * Ids of every user whose stored quota row has `whiteLabel = true`. Used by
   * the tenant-provisioning reconcile to find resellers that should own a
   * tenant. Reads the raw column (see {@link hasWhiteLabelEntitlement}).
   */
  async listWhiteLabelOwnerIds(): Promise<string[]> {
    const rows = await db.query.userQuotaModel.findMany({
      where: { whiteLabel: true },
      columns: { userId: true },
    })
    return rows.map((row) => row.userId)
  }

  async isLimitReached(userId: string, metric: QuotaMetric): Promise<boolean> {
    const [quota, liveCount] = await Promise.all([
      this.getForUser(userId),
      this.store.getLiveCount(userId, metric),
    ])
    if (!quota) {
      return false
    }
    const { limit } = this.readMetricValues(quota, metric)
    return limit !== null && liveCount >= limit
  }

  /**
   * Current distinct humans across an owner's workspaces or a reseller's
   * tenant. `teamMembers` is intentionally read from its source tables: its
   * counter is only a reconcile snapshot and can be stale between syncs.
   * Platform support access is a synthetic membership resolved at read time
   * from `Workspace.supportAccessUntil` — it never creates a `WorkspaceMember`
   * row, so it's never counted here to begin with.
   */
  private async countDistinctTeamMembers(
    scope: TeamMemberScope,
  ): Promise<number> {
    const where = this.workspaceScopeWhere(scope)
    const rows = await db
      .select({ count: countDistinct(workspaceMemberModel.userId) })
      .from(workspaceMemberModel)
      .innerJoin(
        workspaceModel,
        eq(workspaceMemberModel.workspaceId, workspaceModel.id),
      )
      .where(where)
    return rows[0]?.count ?? 0
  }

  /**
   * Workspace predicate for a quota scope. `pool` is a reseller owner's pool:
   * their tenant's workspaces PLUS the root-tenant workspaces they own (made
   * on the platform host), since one `UserQuota` row covers both.
   */
  private workspaceScopeWhere(scope: TeamMemberScope): SQL {
    if ("deployment" in scope) {
      return sql`true`
    }
    if ("pool" in scope) {
      return poolWorkspaceScope(scope.pool.ownerId, scope.pool.tenantId)
    }
    return "ownerId" in scope
      ? eq(workspaceModel.ownerId, scope.ownerId)
      : eq(workspaceModel.tenantId, scope.tenantId)
  }

  /** Source-of-truth team-member count for a reseller owner's pool (tenant + owned root workspaces). */
  countDistinctTeamMembersForPool(
    ownerId: string,
    tenantId: string,
  ): Promise<number> {
    return this.countDistinctTeamMembers({ pool: { ownerId, tenantId } })
  }

  /** Source-of-truth team-member count across the whole deployment. */
  countDistinctTeamMembersForDeployment(): Promise<number> {
    return this.countDistinctTeamMembers({ deployment: true })
  }

  /** Source-of-truth team-member count for the per-owner reconcile. */
  countDistinctTeamMembersForOwner(ownerId: string): Promise<number> {
    return this.countDistinctTeamMembers({ ownerId })
  }

  /** Source-of-truth team-member count for a reseller tenant pool. */
  countDistinctTeamMembersForTenant(tenantId: string): Promise<number> {
    return this.countDistinctTeamMembers({ tenantId })
  }

  /**
   * Live at-limit check for `teamMembers`; the quota row still supplies the
   * plan limit while the distinct member count comes directly from the DB.
   * `additionalCount` generalizes a single pending insert (the default) to a
   * batch — e.g. an owner plus N members created together.
   */
  async isTeamMemberLimitReached(
    scope: TeamMemberScope,
    limitUserId: string,
    additionalCount = 1,
  ): Promise<boolean> {
    const [quota, realCount] = await Promise.all([
      this.getForUser(limitUserId),
      this.countDistinctTeamMembers(scope),
    ])
    if (!quota) {
      return false
    }
    const { limit } = this.readMetricValues(quota, "teamMembers")
    return limit !== null && realCount + additionalCount > limit
  }

  async getRemainingSlots(
    userId: string,
    metric: QuotaMetric,
  ): Promise<number | null> {
    const [quota, liveCount] = await Promise.all([
      this.getForUser(userId),
      this.store.getLiveCount(userId, metric),
    ])
    if (!quota) {
      return null
    }
    const { limit } = this.readMetricValues(quota, metric)
    if (limit === null) {
      return null
    }
    return Math.max(0, limit - liveCount)
  }

  /**
   * Near-real-time `used` per metric, read from the Redis live counters
   * (cold-seeded from the DB, so always at least as fresh as the synced
   * columns). Drives the usage display so the shown number tracks live activity
   * instead of lagging the scheduled `sync-user-quota` job by up to a full sync
   * interval. Limits still come from the (rarely-changing) cached quota row.
   */
  getLiveUsage(userId: string): Promise<Record<QuotaMetric, number>> {
    return this.store.getLiveCounts(userId)
  }

  async increment(userId: string, metric: QuotaMetric): Promise<void> {
    await this.incrementBy(userId, metric, 1)
  }

  /**
   * Write-through a `+count` increment to BOTH the Redis live counter AND the DB
   * `${metric}Used` column, then bust the row cache — identical semantics to
   * `consume` but with a configurable count. This keeps the display (Redis-read)
   * and the gate (`hasCapacity`, DB-read) in lockstep even on bulk-import paths
   * that batch multiple resource creations before the reconcile job runs.
   */
  async incrementBy(
    userId: string,
    metric: QuotaMetric,
    count: number,
  ): Promise<void> {
    if (await this.isRedisOnly(userId, metric)) {
      await this.store.incrementBy(userId, metric, count)
      return
    }
    await this.store.consume(userId, metric, count)
  }

  /** Configured limit for a metric (`null` = unlimited / no quota row). */
  async getLimit(userId: string, metric: QuotaMetric): Promise<number | null> {
    const quota = await this.getForUser(userId)
    if (!quota) {
      return null
    }
    return this.readMetricValues(quota, metric).limit
  }

  /**
   * Whether there is room to create one more of `metric`, based on the
   * DB-synced `used` value (not the live Redis counter). This mirrors the
   * historical `tryIncrement` gate and is used for the synchronous create
   * paths (workspaces, channels, team members).
   */
  async hasCapacity(userId: string, metric: QuotaMetric): Promise<boolean> {
    const quota = await this.getForUser(userId)
    if (!quota) {
      return true
    }
    const { limit, used } = this.readMetricValues(quota, metric)
    return limit === null || used < limit
  }

  /**
   * Atomically admit one live unit using a quota row already loaded by the
   * caller. A missing row is unlimited; no quota row is fetched here.
   */
  admit(
    userId: string,
    metric: QuotaMetric,
    quota: UserQuotaModel | null,
  ): Promise<number | null> {
    const { limit } = this.metricValues(quota, metric)
    return this.store.admit(userId, metric, limit)
  }

  /**
   * Write-through a +1 usage increment to BOTH the DB column and the Redis live
   * counter, then bust the row cache — so the gate (`hasCapacity`, DB-read) and
   * the display (`getLiveUsage`, Redis-read) never disagree. The shared store
   * keeps the two stores in lockstep; the scheduled reconcile is only a backstop.
   */
  async consume(userId: string, metric: QuotaMetric): Promise<void> {
    await this.incrementBy(userId, metric, 1)
  }

  /** Persist an admitted unit and invalidate the quota row cache. */
  async commitAdmission(userId: string, metric: QuotaMetric): Promise<void> {
    if (await this.isRedisOnly(userId, metric)) {
      return
    }
    await this.store.upsertMetricBy(userId, metric, 1)
    await this.store.invalidate(userId)
  }

  /** Best-effort release of one previously admitted live unit. */
  async revokeAdmission(userId: string, metric: QuotaMetric): Promise<void> {
    await this.store.decrementBy(userId, metric, 1)
  }

  async release(userId: string, metric: QuotaMetric): Promise<void> {
    await this.releaseBy(userId, metric, 1)
  }

  async releaseBy(
    userId: string,
    metric: QuotaMetric,
    count: number,
  ): Promise<void> {
    if (await this.isRedisOnly(userId, metric)) {
      await this.store.decrementBy(userId, metric, count)
      return
    }
    await this.store.release(userId, metric, count)
  }

  async tryIncrement(userId: string, metric: QuotaMetric): Promise<boolean> {
    if (!(await this.hasCapacity(userId, metric))) {
      return false
    }
    await this.consume(userId, metric)
    return true
  }

  /**
   * Shared `contacts ⋈ workspace` / `workspaces` / active-channel-`Connection`
   * count block behind both `reconcileOwnerPoolUsage` (tenant-scoped `where`)
   * and `reconcileUserSelfUsage` (owner-scoped `where`) — same three queries,
   * differing only in which workspace predicate is applied.
   *
   * `channelsUsed` counts distinct `Connection` rows (`kind = "channel"` AND
   * `status IN` {@link ACTIVE_CONNECTION_STATUSES}) joined to `workspace`,
   * NOT raw `Inbox` rows: an `Inbox` can exist with no backing `Connection`
   * at all (orphaned) or with one that's paused/needs_reauth/disconnected,
   * and neither case should hold a channel-quota slot.
   */
  private async countWorkspaceScopedUsage(where: SQL): Promise<{
    contactsUsed: number
    workspacesUsed: number
    channelsUsed: number
  }> {
    const [[contactsResult], [workspacesResult], [channelsResult]] =
      await Promise.all([
        db
          .select({ count: count() })
          .from(contactModel)
          .innerJoin(
            workspaceModel,
            eq(contactModel.workspaceId, workspaceModel.id),
          )
          .where(where),

        db.select({ count: count() }).from(workspaceModel).where(where),

        db
          .select({ count: countDistinct(connectionModel.id) })
          .from(connectionModel)
          .innerJoin(
            workspaceModel,
            eq(connectionModel.workspaceId, workspaceModel.id),
          )
          .where(
            and(
              where,
              eq(connectionModel.kind, "channel"),
              inArray(connectionModel.status, ACTIVE_CONNECTION_STATUSES),
            ),
          ),
      ])

    return {
      contactsUsed: contactsResult?.count ?? 0,
      workspacesUsed: workspacesResult?.count ?? 0,
      channelsUsed: channelsResult?.count ?? 0,
    }
  }

  /**
   * Reconcile a reseller owner's `UserQuota.*Used` from the source-of-truth DB
   * counts aggregated across EVERY workspace under their tenant PLUS the
   * root-tenant workspaces the owner created on the platform host — the owner's
   * row is the pool (see `poolWorkspaceScope`). The
   * recomputed counts are authoritative (already reflect deletions) and are
   * assigned directly so freeing pooled resources frees pooled quota.
   * `teamMembers` is `COUNT(DISTINCT userId)`; all other metrics are `COUNT(*)`.
   *
   * `mac` is summed from the `WorkspaceMac` rollup for the CURRENT period only,
   * so it resets naturally at period rollover (mirroring the contacts recount).
   * Only the `*Used` columns are written — limits / plan identity are owned by
   * the billing layer. Not locked against a concurrent sign-up reserve/release:
   * a racing recount can drift the counter by one until the next tick (same
   * accepted drift as `channels`). Replaces the dropped `tenantQuotaService.reconcileFromDb`.
   */
  async reconcileOwnerPoolUsage(
    ownerId: string,
    tenantId: string,
  ): Promise<void> {
    const client = await cacheConnections.useExisting()
    // Read before calculating the ledger sum. The guarded upsert below then
    // leaves a row the quota worker rolled over unchanged.
    const ownerQuota = await db.query.userQuotaModel.findFirst({
      where: { userId: ownerId },
      columns: { periodStart: true },
    })
    const periodStart = ownerQuota?.periodStart ?? null

    const [
      { contactsUsed, workspacesUsed, channelsUsed },
      teamMembersUsed,
      macUsed,
      subAccountsUsed,
    ] = await Promise.all([
      this.countWorkspaceScopedUsage(poolWorkspaceScope(ownerId, tenantId)),
      this.countDistinctTeamMembers({ pool: { ownerId, tenantId } }),
      workspaceMacRepository.sumForTenant(tenantId, ownerId),
      // Self-heals leaked/released slots and seeds resellers that predate the
      // sub-accounts limit. The owner's own tenant is root-free here.
      tenantId === ROOT_TENANT_ID
        ? Promise.resolve(0)
        : tenantRepository.countSubAccounts({ tenantId, ownerId }),
    ])

    await db
      .insert(userQuotaModel)
      .values({
        userId: ownerId,
        contactsUsed,
        subAccountsUsed,
        teamMembersUsed,
        workspacesUsed,
        channelsUsed,
        macUsed,
        periodStart,
        syncedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: userQuotaModel.userId,
        set: {
          contactsUsed,
          teamMembersUsed,
          workspacesUsed,
          channelsUsed,
          subAccountsUsed,
          macUsed: sql`CASE
            WHEN ${userQuotaModel.periodStart} IS NOT DISTINCT FROM ${periodStart}
            THEN GREATEST(${userQuotaModel.macUsed}, ${macUsed})
            ELSE ${userQuotaModel.macUsed}
          END`,
          syncedAt: new Date(),
          updatedAt: sql`CURRENT_TIMESTAMP`,
        },
      })

    await client.hset(
      this.store.liveKey(ownerId),
      "contacts",
      String(contactsUsed),
      "teamMembers",
      String(teamMembersUsed),
      "workspaces",
      String(workspacesUsed),
      "channels",
      String(channelsUsed),
      "subAccounts",
      String(subAccountsUsed),
    )
    if (periodStart) {
      await this.raiseLiveMac({
        userId: ownerId,
        value: macUsed,
        periodIso: periodStart.toISOString(),
      })
    }

    await this.store.invalidate(ownerId)
  }
  /** Seeds the pool's usage row (all zero); a no-op when it already exists. */
  async ensureDeploymentPoolRow(poolUserId: string): Promise<void> {
    await db
      .insert(userQuotaModel)
      .values({ userId: poolUserId })
      .onConflictDoNothing({ target: userQuotaModel.userId })
  }

  /**
   * Grounds the enterprise deployment pool's usage on the source tables for the
   * given UTC month. Resource metrics (workspaces, channels, team members) are
   * assigned; usage metrics (MAC, monthly and lifetime bot messages) only ever
   * rise within a period (their live counters are Redis-only and can lead the
   * ledgers), and reset when the stored period differs from `periodStart`.
   * Only usage/period columns are written — limits come from the license.
   */
  async reconcileDeploymentPoolUsage(input: {
    poolUserId: string
    periodStart: Date
    periodEnd: Date
  }): Promise<{ rolledOver: boolean }> {
    const { poolUserId, periodStart, periodEnd } = input
    const everyWorkspace = sql`true`
    const [
      counts,
      teamMembersUsed,
      macLedger,
      monthlyLedger,
      lifetimeLedger,
      existing,
    ] = await Promise.all([
      this.countWorkspaceScopedUsage(everyWorkspace),
      this.countDistinctTeamMembersForDeployment(),
      workspaceMacRepository.sumForPeriod(periodStart),
      workspaceBotMessageUsageRepository.sumForPeriod(periodStart),
      workspaceBotMessageUsageRepository.sumLifetime(),
      db.query.userQuotaModel.findFirst({
        where: { userId: poolUserId },
        columns: { periodStart: true },
      }),
    ])
    const rolledOver =
      existing?.periodStart?.getTime() !== periodStart.getTime()

    const usage = {
      contactsUsed: counts.contactsUsed,
      workspacesUsed: counts.workspacesUsed,
      channelsUsed: counts.channelsUsed,
      teamMembersUsed,
      periodStart,
      periodEnd,
      monthlyBotMessagesPeriodStart: periodStart,
    }
    // Usage metrics only ever rise within a period: the stored value may be
    // ahead of the ledger (a concurrent admission), so never lower it. A new
    // period replaces them outright.
    const rising = (
      column:
        | typeof userQuotaModel.macUsed
        | typeof userQuotaModel.monthlyBotMessagesUsed
        | typeof userQuotaModel.botMessagesUsed,
      ledger: number,
      reset: boolean,
    ) => (reset ? ledger : sql`GREATEST(${column}, ${ledger})`)
    await db
      .insert(userQuotaModel)
      .values({
        userId: poolUserId,
        ...usage,
        macUsed: macLedger,
        monthlyBotMessagesUsed: monthlyLedger,
        botMessagesUsed: lifetimeLedger,
        syncedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: userQuotaModel.userId,
        set: {
          ...usage,
          macUsed: rising(userQuotaModel.macUsed, macLedger, rolledOver),
          monthlyBotMessagesUsed: rising(
            userQuotaModel.monthlyBotMessagesUsed,
            monthlyLedger,
            rolledOver,
          ),
          botMessagesUsed: rising(
            userQuotaModel.botMessagesUsed,
            lifetimeLedger,
            false,
          ),
          syncedAt: new Date(),
          updatedAt: sql`CURRENT_TIMESTAMP`,
        },
      })

    const client = await cacheConnections.useExisting()
    const liveKey = this.store.liveKey(poolUserId)
    const periodIso = periodStart.toISOString()
    // Assigned resource metrics: a plain overwrite is correct.
    await client.hset(
      liveKey,
      "contacts",
      String(usage.contactsUsed),
      "workspaces",
      String(usage.workspacesUsed),
      "channels",
      String(usage.channelsUsed),
      "teamMembers",
      String(usage.teamMembersUsed),
    )
    if (rolledOver) {
      // New month: marker and reset values land in one MULTI so a reader never
      // sees the new marker beside last month's count.
      await client
        .multi()
        .hset(
          liveKey,
          "mac",
          String(macLedger),
          "macPeriodStart",
          periodIso,
          "monthlyBotMessages",
          String(monthlyLedger),
        )
        .exec()
    } else {
      await Promise.all([
        this.raiseLiveCounter({
          userId: poolUserId,
          field: "mac",
          value: macLedger,
          periodField: "macPeriodStart",
          periodIso,
        }),
        this.raiseLiveCounter({
          userId: poolUserId,
          field: "monthlyBotMessages",
          value: monthlyLedger,
        }),
      ])
    }
    await this.raiseLiveCounter({
      userId: poolUserId,
      field: "botMessages",
      value: lifetimeLedger,
    })
    await this.store.invalidate(poolUserId)
    return { rolledOver }
  }

  /**
   * Reconciles the quota row that owns a workspace teardown. Active reseller
   * tenants pool usage on their owner; platform users reconcile only their own
   * workspaces.
   */
  async reconcileOwnerAfterTeardown(
    ownerId: string,
    tenantId?: string,
  ): Promise<void> {
    await this.reconcileUserSelfUsage(ownerId)

    const tenant =
      tenantId && tenantId !== ROOT_TENANT_ID
        ? await tenantRepository.findById(tenantId)
        : await tenantRepository.findByOwner(ownerId)
    if (tenant?.status === "active" && tenant.ownerId) {
      await this.reconcileOwnerPoolUsage(tenant.ownerId, tenant.id)
    }
  }

  /**
   * Pure read of a metric's configured limit + DB-synced used value from a
   * quota row (`null` row → unlimited/unused). Exposed for the level-aware
   * usage-summary display in `QuotaEnforcementService`.
   */
  metricValues(
    quota: UserQuotaModel | null,
    metric: QuotaMetric,
  ): { limit: number | null; used: number } {
    if (!quota) {
      return { limit: null, used: 0 }
    }
    return this.readMetricValues(quota, metric)
  }

  private readMetricValues(
    quota: UserQuotaModel,
    metric: QuotaMetric,
  ): { limit: number | null; used: number } {
    switch (metric) {
      case "workspaces":
        return { limit: quota.workspacesLimit, used: quota.workspacesUsed }
      case "channels":
        return { limit: quota.channelsLimit, used: quota.channelsUsed }
      case "teamMembers":
        return { limit: quota.teamMembersLimit, used: quota.teamMembersUsed }
      case "subAccounts":
        return { limit: quota.subAccountsLimit, used: quota.subAccountsUsed }
      case "contacts":
        return { limit: quota.contactsLimit, used: quota.contactsUsed }
      case "mac":
        return { limit: quota.macLimit, used: quota.macUsed }
      case "botMessages":
        return {
          limit: quota.botMessagesLimit,
          used: quota.botMessagesUsed,
        }
      case "monthlyBotMessages":
        return {
          limit: quota.monthlyBotMessagesLimit,
          used: quota.monthlyBotMessagesUsed,
        }
      default:
        return { limit: null, used: 0 }
    }
  }

  /**
   * `sync-user-quota.ts` reconcileUser (non-reseller path): re-grounds a
   * plain user's own `UserQuota.*Used` from the source-of-truth DB counts —
   * modeled directly on `reconcileOwnerPoolUsage` above (same `Promise.all`
   * shape, same "assigned directly, NOT GREATEST" semantics so deletions
   * free quota). Unlike the pool path, the live-counter `hset` here has NO
   * `mac` field — mac is reconciled separately by the caller via
   * `raiseMacUsed`/the ledger reconcile, using the markers this method
   * returns from one round-trip (`macUsed`, `periodStart`, `periodEnd`,
   * `monthlyBotMessagesPeriodStart`).
   */
  async reconcileUserSelfUsage(userId: string): Promise<{
    macUsed: number
    periodStart: Date | null
    periodEnd: Date | null
    monthlyBotMessagesPeriodStart: Date | null
  }> {
    const client = await cacheConnections.useExisting()

    const [{ contactsUsed, workspacesUsed, channelsUsed }, teamMembersUsed] =
      await Promise.all([
        this.countWorkspaceScopedUsage(eq(workspaceModel.ownerId, userId)),
        this.countDistinctTeamMembersForOwner(userId),
      ])

    await db
      .insert(userQuotaModel)
      .values({
        userId,
        contactsUsed,
        teamMembersUsed,
        workspacesUsed,
        channelsUsed,
        syncedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: userQuotaModel.userId,
        set: {
          // Authoritative current count from the source tables (already
          // reflects deletions). Assigned directly — NOT GREATEST — so
          // removing contacts, team members, workspaces, or channels frees
          // quota.
          contactsUsed,
          teamMembersUsed,
          workspacesUsed,
          channelsUsed,
          syncedAt: new Date(),
          updatedAt: sql`CURRENT_TIMESTAMP`,
        },
      })

    // Mirror the live counters to the same authoritative current counts.
    // No `mac` field here — this path's mac reconcile is separate.
    await client.hset(
      this.store.liveKey(userId),
      "contacts",
      String(contactsUsed),
      "teamMembers",
      String(teamMembersUsed),
      "workspaces",
      String(workspacesUsed),
      "channels",
      String(channelsUsed),
    )

    const stored = await db.query.userQuotaModel.findFirst({
      where: { userId },
      columns: {
        macUsed: true,
        periodStart: true,
        periodEnd: true,
        monthlyBotMessagesPeriodStart: true,
      },
    })

    return {
      macUsed: stored?.macUsed ?? 0,
      periodStart: stored?.periodStart ?? null,
      periodEnd: stored?.periodEnd ?? null,
      monthlyBotMessagesPeriodStart:
        stored?.monthlyBotMessagesPeriodStart ?? null,
    }
  }

  /**
   * Raises `macUsed` without ever overwriting a concurrent billing rollover.
   * The conflict predicate pins the update to the caller's billing period.
   */
  async raiseMacUsed(input: {
    userId: string
    value: number
    periodStart: Date
  }): Promise<void> {
    await db
      .insert(userQuotaModel)
      .values({
        userId: input.userId,
        macUsed: input.value,
        periodStart: input.periodStart,
        syncedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: userQuotaModel.userId,
        setWhere: sql`${userQuotaModel.periodStart} IS NOT DISTINCT FROM ${input.periodStart}`,
        set: {
          macUsed: sql`GREATEST(${userQuotaModel.macUsed}, ${input.value})`,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        },
      })
  }

  /**
   * Raises a live counter only when it is behind `value` (see
   * `RAISE_LIVE_COUNTER_LUA`). With `periodField`/`periodIso` the raise applies
   * only while the counter still belongs to the period read by the caller.
   */
  async raiseLiveCounter(input: {
    userId: string
    field: string
    value: number
    periodField?: string
    periodIso?: string
  }): Promise<void> {
    const client = await cacheConnections.useExisting()
    await client.eval(
      RAISE_LIVE_COUNTER_LUA,
      1,
      this.store.liveKey(input.userId),
      input.periodField ?? "",
      input.periodIso ?? "",
      input.field,
      String(input.value),
    )
  }

  raiseLiveMac(input: {
    userId: string
    value: number
    periodIso: string
  }): Promise<void> {
    return this.raiseLiveCounter({
      userId: input.userId,
      field: "mac",
      value: input.value,
      periodField: "macPeriodStart",
      periodIso: input.periodIso,
    })
  }

  /**
   * `sync-user-quota.ts` reconcileMonthlyBotMessages: applies the resolved
   * reset/stamp decision. The `reset` branch zeroes `monthlyBotMessagesUsed`
   * and stamps the period; the else branch stamps only (adopt-into-current-
   * period for an unstamped row, without touching the counter). Ordering is
   * load-bearing: the DB counter is zeroed BEFORE the live Redis field, so a
   * crash between the two writes fails closed (briefly over-blocks) rather
   * than open — the caller must still write the live
   * `monthlyBotMessages` hash field AFTER calling this, in that order.
   */
  async applyMonthlyBotMessagesReset(input: {
    userId: string
    periodStart: Date | null
    reset: boolean
  }): Promise<void> {
    const { userId, periodStart, reset } = input

    if (reset) {
      await db
        .insert(userQuotaModel)
        .values({
          userId,
          monthlyBotMessagesUsed: 0,
          monthlyBotMessagesPeriodStart: periodStart,
          syncedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: userQuotaModel.userId,
          set: {
            monthlyBotMessagesUsed: 0,
            monthlyBotMessagesPeriodStart: periodStart,
            updatedAt: sql`CURRENT_TIMESTAMP`,
          },
        })
      return
    }

    // Unstamped row: adopt into the current period without touching the counter.
    await db
      .insert(userQuotaModel)
      .values({
        userId,
        monthlyBotMessagesPeriodStart: periodStart,
        syncedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: userQuotaModel.userId,
        set: {
          monthlyBotMessagesPeriodStart: periodStart,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        },
      })
  }
}

export const userQuotaService = new UserQuotaService()
