import {
  nextUsageReset,
  startOfMinuteUtc,
  toUsageAccount,
  type UsageAccount,
  usageMonth,
} from "@chatbotx.io/analytics/mac-period"
import {
  and,
  count,
  countDistinct,
  db,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  or,
  type SQL,
  sql,
} from "@chatbotx.io/database/client"
import {
  ACTIVE_CONNECTION_STATUSES,
  planStatuses,
} from "@chatbotx.io/database/partials"
import { tenantRepository } from "@chatbotx.io/database/repositories/tenant"
import { poolWorkspaceScope } from "@chatbotx.io/database/repositories/workspace"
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
import {
  cacheConnections,
  distributedLock,
  distributedStore,
  isLockAcquisitionError,
} from "@chatbotx.io/redis"
import { USER_QUOTA_LABEL } from "@chatbotx.io/utils"
import { BaseService } from "../base.service"
import { ownAiKeyBlockedException } from "../errors"
import { logger } from "../logger"
import {
  type QuotaLevelStore,
  type QuotaRow,
  readQuotaMetric,
  type TeamMemberScope,
} from "../quota-shared/level-store"
import {
  LiveCounterStore,
  type QuotaMetric,
} from "../quota-shared/live-counter-store"
import { isBillingEnabled } from "../user/entitlements"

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

interface DefaultPlanSnapshot {
  botMessagesLimit: number | null
  channelsLimit: number | null
  contactsLimit: number | null
  customAppCredentials?: boolean
  macLimit: number | null
  monthlyBotMessagesLimit: number | null
  /** Absent in snapshots published before the flag existed: not blocked. */
  ownAiKeysBlocked?: boolean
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
  | "ownAiKeysBlocked"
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

/** Not a `quota:*` admission key: admission never takes this lock, nor the reverse. */
const usageLockKey = (userId: string): string => `quota-usage:${userId}`
/** Extended while the holder runs; a dead holder's lock ends before a recount gives up. */
const USAGE_LOCK_TTL_SECONDS = 20
/** Short: the scheduled sync repeats every reconcile, so one may be skipped. */
const RECONCILE_LOCK_WAIT_SECONDS = 5
/** Long: nothing else lowers `macUsed` before the next monthly reset. */
const RECOUNT_LOCK_WAIT_SECONDS = 30

/** Live-hash field stamping which usage month the monthly counters belong to. */
const MAC_PERIOD_FIELD = "macPeriodStart"

/**
 * Overwrites both live monthly counters only while the hash still carries the
 * stamp the caller read, so a slow run cannot erase a newer month's increments.
 * KEYS: live hash. ARGV: stamp field, expected stamp, new stamp, mac,
 * monthlyBotMessages.
 */
const REPLACE_LIVE_USAGE_LUA = `
if redis.call("HGET", KEYS[1], ARGV[1]) ~= ARGV[2] then return 0 end
redis.call("HSET", KEYS[1], ARGV[1], ARGV[3], "mac", ARGV[4], "monthlyBotMessages", ARGV[5])
return 1
`

/**
 * Stamps the usage month and returns the live MAC count in one step, only while
 * the hash still carries the stamp the caller read: a count read before another
 * worker's reset must not be adopted into the new month.
 * KEYS: live hash. ARGV: stamp field, expected stamp ("" if none), new stamp.
 */
const ADOPT_LIVE_USAGE_LUA = `
if (redis.call("HGET", KEYS[1], ARGV[1]) or "") ~= ARGV[2] then return false end
redis.call("HSET", KEYS[1], ARGV[1], ARGV[3])
return redis.call("HGET", KEYS[1], "mac")
`

/**
 * Overwrites the live MAC counter alone, unless the hash carries another month's
 * stamp (the sync then restores it from the DB).
 * KEYS: live hash. ARGV: stamp field, expected stamp, mac.
 */
const ASSIGN_LIVE_MAC_LUA = `
local stamp = redis.call("HGET", KEYS[1], ARGV[1])
if stamp and stamp ~= ARGV[2] then return 0 end
redis.call("HSET", KEYS[1], "mac", ARGV[3])
return 1
`

/** What the monthly usage reset is decided from. */
type UsageMarkers = UsageAccount & {
  macUsed: number
  monthlyBotMessagesUsed: number
}

/** Matches the row only while its usage month is still the one the caller read. */
const sameUsageStart = (usageStart: Date | null): SQL =>
  usageStart
    ? eq(userQuotaModel.monthlyBotMessagesPeriodStart, usageStart)
    : isNull(userQuotaModel.monthlyBotMessagesPeriodStart)

/** Rows whose `botMessagesUsed` no longer counts: a plan without a lifetime cap. */
const uncappedBotMessages = (): (SQL | undefined)[] => [
  isNotNull(userQuotaModel.planStatus),
  isNull(userQuotaModel.botMessagesLimit),
  gt(userQuotaModel.botMessagesUsed, 0),
]

/** Scopes a user or pool level counts; the deployment scope is the deployment level's. */
type UserTeamMemberScope = Exclude<TeamMemberScope, { deployment: true }>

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

  /** This user's quota row as a {@link QuotaLevelStore} for enforcement. */
  forUser(userId: string): QuotaLevelStore {
    return {
      id: userId,
      admit: (metric, quota) => this.admit(userId, metric, quota),
      commitAdmission: (metric) => this.commitAdmission(userId, metric),
      consume: (metric) => this.consume(userId, metric),
      getQuota: () => this.getForUser(userId),
      getRemainingSlots: (metric, preloadedQuota) =>
        this.getRemainingSlots(userId, metric, preloadedQuota),
      hasCapacity: (metric) => this.hasCapacity(userId, metric),
      incrementBy: (metric, count) => this.incrementBy(userId, metric, count),
      isLimitReached: (metric) => this.isLimitReached(userId, metric),
      isTeamMemberLimitReached: (scope, additionalCount) => {
        // The deployment scope belongs to the deployment level alone.
        if ("deployment" in scope) {
          return Promise.resolve(false)
        }
        return additionalCount === undefined
          ? this.isTeamMemberLimitReached(scope, userId)
          : this.isTeamMemberLimitReached(scope, userId, additionalCount)
      },
      releaseBy: (metric, count) => this.releaseBy(userId, metric, count),
      revokeAdmission: (metric) => this.revokeAdmission(userId, metric),
    }
  }

  async getForUser(userId: string): Promise<UserQuotaModel | null> {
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

  /** Read the published entitlement directly so an open configuration page
   * cannot keep using a cached grant after the reseller loses it. */
  async canConfigureResellerAi(userId: string): Promise<boolean> {
    const quota = await db.query.userQuotaModel.findFirst({
      where: { userId },
      columns: { aiResale: true, planStatus: true, periodEnd: true },
    })
    if (!quota?.aiResale) {
      return false
    }
    return (
      quota.planStatus === planStatuses.enum.active ||
      (quota.planStatus === planStatuses.enum.trial &&
        (quota.periodEnd === null || quota.periodEnd.getTime() > Date.now()))
    )
  }

  /**
   * Whether this user's plan refuses connecting or replacing an own AI provider
   * key. Reads the row directly, never the cached/overlaid `getForUser()`, so a
   * plan change applies at once. No row means not blocked, and so does a
   * deployment that does not bill (a stored `true` no longer applies there).
   */
  async isOwnAiKeyBlocked(userId: string): Promise<boolean> {
    if (!(await isBillingEnabled())) {
      return false
    }
    const quota = await db.query.userQuotaModel.findFirst({
      where: { userId },
      columns: { ownAiKeysBlocked: true },
    })
    return quota?.ownAiKeysBlocked === true
  }

  /** `isOwnAiKeyBlocked` for the owner of a workspace, whose plan governs it. */
  async isOwnAiKeyBlockedInWorkspace(workspaceId: string): Promise<boolean> {
    const workspace = await db.query.workspaceModel.findFirst({
      where: { id: workspaceId },
      columns: { ownerId: true },
    })
    return workspace ? await this.isOwnAiKeyBlocked(workspace.ownerId) : false
  }

  /**
   * Call before connecting or replacing an own AI provider key, and before the
   * key is sent to the provider. Disconnecting, switching on/off and changing
   * the model of a connected key stay allowed and must not call this.
   */
  async assertOwnAiKeyAllowed(workspaceId: string): Promise<void> {
    if (await this.isOwnAiKeyBlockedInWorkspace(workspaceId)) {
      throw ownAiKeyBlockedException()
    }
  }

  /** The billing-worker-published plan status, or `null` when never synced. */
  async getPlanStatus(userId: string): Promise<string | null> {
    const quota = await db.query.userQuotaModel.findFirst({
      where: { userId },
      columns: { planStatus: true },
    })
    return quota?.planStatus ?? null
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
    if (!(await isBillingEnabled())) {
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
        ownAiKeysBlocked: snapshot.ownAiKeysBlocked === true,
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
    // Default-plan snapshots are a billing concept. Without billing (community,
    // or enterprise with no `billing` license feature), a shared or stale Redis
    // carrying `entitlements:default-plan` must never impose plan limits.
    if (!(await isBillingEnabled())) {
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
      aiCreditLimit: 0,
      aiCreditUsed: 0,
      aiCreditPlanGranted: 0,
      monthlyAiCreditsLimit: 0,
      monthlyAiCreditsUsed: 0,
      whiteLabel: false,
      ssoSaml: false,
      saasMode: false,
      aiResale: false,
      customAppCredentials: false,
      ownAiKeysBlocked: false,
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
      ownAiKeysBlocked:
        base.ownAiKeysBlocked || snapshot.ownAiKeysBlocked === true,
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
        aiResale: false,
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
    const { limit } = readQuotaMetric(quota, metric)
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
    scope: UserTeamMemberScope,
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
  private workspaceScopeWhere(scope: UserTeamMemberScope): SQL {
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
    scope: UserTeamMemberScope,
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
    const { limit } = readQuotaMetric(quota, "teamMembers")
    return limit !== null && realCount + additionalCount > limit
  }

  async getRemainingSlots(
    userId: string,
    metric: QuotaMetric,
    preloadedQuota?: QuotaRow | null,
  ): Promise<number | null> {
    const [quota, liveCount] = await Promise.all([
      preloadedQuota === undefined ? this.getForUser(userId) : preloadedQuota,
      this.store.getLiveCount(userId, metric),
    ])
    if (!quota) {
      return null
    }
    const { limit } = readQuotaMetric(quota, metric)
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
    // Lifetime messages count only under a lifetime cap, so the unused part of
    // a lifetime pack is the same after any plan change.
    if (metric === "botMessages" && (await this.hasUncappedPlan(userId))) {
      return
    }
    await this.store.consume(userId, metric, count)
  }

  private async hasUncappedPlan(userId: string): Promise<boolean> {
    const quota = await this.getForUser(userId)
    return Boolean(quota?.planStatus) && quota?.botMessagesLimit === null
  }

  /** Configured limit for a metric (`null` = unlimited / no quota row). */
  async getLimit(userId: string, metric: QuotaMetric): Promise<number | null> {
    const quota = await this.getForUser(userId)
    if (!quota) {
      return null
    }
    return readQuotaMetric(quota, metric).limit
  }

  /**
   * Whether there is room to create one more of `metric`, based on the
   * DB-synced `used` value (not the live Redis counter). Used for the
   * synchronous create paths (workspaces, channels, team members).
   */
  async hasCapacity(userId: string, metric: QuotaMetric): Promise<boolean> {
    const quota = await this.getForUser(userId)
    if (!quota) {
      return true
    }
    const { limit, used } = readQuotaMetric(quota, metric)
    return limit === null || used < limit
  }

  /**
   * Atomically admit one live unit using a quota row already loaded by the
   * caller. A missing row is unlimited; no quota row is fetched here.
   */
  admit(
    userId: string,
    metric: QuotaMetric,
    quota: QuotaRow | null,
  ): Promise<number | null> {
    const { limit } = readQuotaMetric(quota, metric)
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
    await this.store.release(userId, metric, count)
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
   * `mac` is summed from the `WorkspaceMac` rollup of the current usage month
   * and only ever raised; `sync-user-quota` restarts it when the month ends.
   * Only the `*Used` columns are written — limits / plan identity are owned by
   * the billing layer. Not locked against a concurrent sign-up reserve/release:
   * a racing recount can drift the counter by one until the next tick (same
   * accepted drift as `channels`). Replaces the dropped `tenantQuotaService.reconcileFromDb`.
   *
   * Takes the usage lock (see {@link withUsageLock}). A tenant suspended by then
   * is no pool: its owner gets their own counts instead.
   */
  async reconcileOwnerPoolUsage(
    ownerId: string,
    tenantId: string,
  ): Promise<void> {
    await this.withUsageLock(ownerId, async (poolTenantId) => {
      if (poolTenantId === tenantId) {
        await this.writeOwnerPoolUsage(ownerId, tenantId)
      } else if (poolTenantId === null) {
        await this.reconcileUserSelfUsage(ownerId)
        await this.store.invalidate(ownerId)
      }
    })
  }

  /** The caller holds the usage lock. */
  private async writeOwnerPoolUsage(
    ownerId: string,
    tenantId: string,
  ): Promise<void> {
    const client = await cacheConnections.useExisting()
    // Read before calculating the ledger sum. The guarded upsert below then
    // leaves a row whose usage month was reset meanwhile unchanged.
    const markers = await this.getUsageMarkers(ownerId)
    if (!markers) {
      return
    }
    const { usageStart } = markers
    const periodStart = usageStart ?? usageMonth(new Date(), markers).start

    const [
      { contactsUsed, workspacesUsed, channelsUsed },
      teamMembersUsed,
      macUsed,
      subAccountsUsed,
    ] = await Promise.all([
      this.countWorkspaceScopedUsage(poolWorkspaceScope(ownerId, tenantId)),
      this.countDistinctTeamMembers({ pool: { ownerId, tenantId } }),
      this.sumUsageLedger({ userId: ownerId, tenantId, periodStart }),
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
            WHEN ${sameUsageStart(usageStart)}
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
    if (usageStart) {
      await this.raiseLiveMac({
        userId: ownerId,
        value: Math.max(macUsed, markers.macUsed),
        periodIso: usageStart.toISOString(),
      })
    }

    await this.store.invalidate(ownerId)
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
    const tenant =
      tenantId && tenantId !== ROOT_TENANT_ID
        ? await tenantRepository.findById(tenantId)
        : await tenantRepository.findByOwner(ownerId)
    const isActivePool = tenant?.status === "active"
    // The pool's recount covers its owner. Writing their own counts first would
    // leave those in the pool's row if the usage lock stays busy.
    if (!(isActivePool && tenant.ownerId === ownerId)) {
      await this.reconcileUserSelfUsage(ownerId)
    }
    if (!(isActivePool && tenant.ownerId)) {
      return
    }
    try {
      await this.reconcileOwnerPoolUsage(tenant.ownerId, tenant.id)
    } catch (err) {
      // The teardown is done and the sync recounts every active pool, so a busy
      // lock must not fail it.
      if (!isLockAcquisitionError(err, usageLockKey(tenant.ownerId))) {
        throw err
      }
      logger.warn(
        { err, ownerId: tenant.ownerId, tenantId: tenant.id },
        "user-quota: usage lock busy, the pool recount waits for the next sync",
      )
    }
  }

  /**
   * `sync-user-quota.ts` reconcileUser (non-reseller path): re-grounds a
   * plain user's own `UserQuota.*Used` from the source-of-truth DB counts —
   * modeled directly on `reconcileOwnerPoolUsage` above (same `Promise.all`
   * shape, same "assigned directly, NOT GREATEST" semantics so deletions
   * free quota). Unlike the pool path, nothing here touches `mac` — the caller
   * reconciles it with the usage month (see {@link getUsageMarkers}).
   */
  async reconcileUserSelfUsage(userId: string): Promise<void> {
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
  }

  /**
   * Runs `fn` alone among the writers that set `macUsed` (row and live counter)
   * from the ledger, so a sync cannot put back the pool's sum a recount just
   * replaced. `fn` gets the tenant whose pool the user's row holds, `null` for
   * their own usage; it must read the usage markers itself, inside the lock.
   *
   * Not re-entrant: `fn` must not call `reconcileOwnerPoolUsage`,
   * `restartMonthlyUsage` or `recountOwnMac`. Rejects with a
   * `LockAcquisitionError` when the lock stays busy for `waitSeconds`.
   */
  async withUsageLock<T>(
    userId: string,
    fn: (poolTenantId: string | null) => Promise<T>,
    waitSeconds = RECONCILE_LOCK_WAIT_SECONDS,
  ): Promise<T> {
    return await distributedLock.runExclusive({
      key: usageLockKey(userId),
      timeoutInSeconds: USAGE_LOCK_TTL_SECONDS,
      retryTimeoutInSeconds: waitSeconds,
      fn: async () => {
        // Not the cached tenant: that can still be active after a suspension.
        const tenant = await tenantRepository.findByOwner(userId)
        return await fn(tenant?.status === "active" ? tenant.id : null)
      },
    })
  }

  /** `null` when the user no longer exists. */
  async getUsageMarkers(userId: string): Promise<UsageMarkers | null> {
    const [quota, user] = await Promise.all([
      db.query.userQuotaModel.findFirst({
        where: { userId },
        columns: {
          macUsed: true,
          monthlyBotMessagesUsed: true,
          periodStart: true,
          periodEnd: true,
          monthlyBotMessagesPeriodStart: true,
        },
      }),
      db.query.userModel.findFirst({
        where: { id: userId },
        columns: { createdAt: true },
      }),
    ])
    if (!user) {
      return null
    }

    return {
      ...toUsageAccount(
        quota ?? { periodStart: null, periodEnd: null },
        user.createdAt,
      ),
      macUsed: quota?.macUsed ?? 0,
      monthlyBotMessagesUsed: quota?.monthlyBotMessagesUsed ?? 0,
    }
  }

  /**
   * MAC of the ledger rows of the usage month starting at `periodStart`: the
   * tenant pool's when `tenantId` is set, else the user's own.
   */
  async sumUsageLedger(input: {
    userId: string
    tenantId: string | null
    periodStart: Date
  }): Promise<number> {
    const { userId, tenantId } = input
    // Stamps written before the monthly reset can carry seconds.
    const periodStart = startOfMinuteUtc(input.periodStart)
    return tenantId
      ? await workspaceMacRepository.sumForTenant({
          tenantId,
          poolOwnerId: userId,
          periodStart,
        })
      : await workspaceMacRepository.sumForOwner({
          ownerId: userId,
          periodStart,
        })
  }

  /** The raw live MAC count and the usage month stamp on the live hash. */
  async getLiveMacState(
    userId: string,
  ): Promise<{ mac: string | null; stamp: string | null }> {
    const client = await cacheConnections.useExisting()
    const [mac, stamp] = await client.hmget(
      this.store.liveKey(userId),
      "mac",
      MAC_PERIOD_FIELD,
    )
    return { mac: mac ?? null, stamp: stamp ?? null }
  }

  /**
   * Puts the usage month on a live hash, keeping its counts. Resolves the live
   * MAC count, or `null` when there is none or the stamp is no longer
   * `expectedStamp`.
   */
  async adoptLiveUsage(input: {
    userId: string
    expectedStamp: string | null
    usageStart: Date
  }): Promise<string | null> {
    const client = await cacheConnections.useExisting()
    const mac = await client.eval(
      ADOPT_LIVE_USAGE_LUA,
      1,
      this.store.liveKey(input.userId),
      MAC_PERIOD_FIELD,
      input.expectedStamp ?? "",
      input.usageStart.toISOString(),
    )
    return typeof mac === "string" ? mac : null
  }

  /**
   * Raises `macUsed` without ever overwriting a concurrent usage reset.
   * The conflict predicate pins the update to the caller's usage month.
   */
  async raiseMacUsed(input: {
    userId: string
    value: number
    usageStart: Date
  }): Promise<void> {
    await db
      .insert(userQuotaModel)
      .values({
        userId: input.userId,
        macUsed: input.value,
        monthlyBotMessagesPeriodStart: input.usageStart,
        syncedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: userQuotaModel.userId,
        setWhere: sameUsageStart(input.usageStart),
        set: {
          macUsed: sql`GREATEST(${userQuotaModel.macUsed}, ${input.value})`,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        },
      })
  }

  /**
   * Raises the live MAC counter only when it is behind `value` and still
   * belongs to `periodIso` (see `LiveCounterStore.raise`).
   */
  async raiseLiveMac(input: {
    userId: string
    value: number
    periodIso: string
  }): Promise<void> {
    await this.store.raise(input.userId, {
      field: "mac",
      value: input.value,
      periodField: MAC_PERIOD_FIELD,
      periodIso: input.periodIso,
    })
  }

  /**
   * Stamps the first usage month of a row that never had one. The counters are
   * kept: they hold usage from before the monthly reset covered this row.
   */
  async stampUsageMonth(userId: string, usageStart: Date): Promise<void> {
    await db
      .update(userQuotaModel)
      .set({
        monthlyBotMessagesPeriodStart: usageStart,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(and(eq(userQuotaModel.userId, userId), sameUsageStart(null)))
  }

  /**
   * Restarts the monthly counters in one UPDATE guarded by the old stamp, so
   * concurrent workers reset once. AI credit is counted in the DB only; the live
   * MAC and bot-message counters are written after the UPDATE, and the
   * old stamp is put on the live hash first, so a crash in between leaves a
   * stamp that differs from the DB and the next sync restores the DB values.
   * Resolves `false` when another worker reset first.
   */
  async resetUsageMonth(input: {
    userId: string
    /** `null` for a row that was never stamped. */
    previousStart: Date | null
    usageStart: Date
    macUsed: number
  }): Promise<boolean> {
    const { userId, previousStart, usageStart, macUsed } = input
    const previousStamp = previousStart?.toISOString() ?? ""
    const client = await cacheConnections.useExisting()
    await client.hsetnx(
      this.store.liveKey(userId),
      MAC_PERIOD_FIELD,
      previousStamp,
    )

    const reset = await db
      .update(userQuotaModel)
      .set({
        macUsed,
        monthlyBotMessagesUsed: 0,
        monthlyAiCreditsUsed: 0,
        monthlyBotMessagesPeriodStart: usageStart,
        updatedAt: sql`CURRENT_TIMESTAMP`,
      })
      .where(
        and(eq(userQuotaModel.userId, userId), sameUsageStart(previousStart)),
      )
      .returning({ userId: userQuotaModel.userId })

    if (reset.length === 0) {
      return false
    }

    await this.replaceLiveUsage({
      userId,
      expectedStamp: previousStamp,
      usageStart,
      macUsed,
      monthlyBotMessagesUsed: 0,
    })
    return true
  }

  /**
   * Overwrites both live monthly counters with the given usage month's values,
   * unless the live hash no longer carries `expectedStamp`.
   */
  async replaceLiveUsage(input: {
    userId: string
    expectedStamp: string
    usageStart: Date
    macUsed: number
    monthlyBotMessagesUsed: number
  }): Promise<void> {
    const client = await cacheConnections.useExisting()
    await client.eval(
      REPLACE_LIVE_USAGE_LUA,
      1,
      this.store.liveKey(input.userId),
      MAC_PERIOD_FIELD,
      input.expectedStamp,
      input.usageStart.toISOString(),
      String(input.macUsed),
      String(input.monthlyBotMessagesUsed),
    )
    await this.store.invalidate(input.userId)
  }

  /**
   * When the monthly counters next restart if no new billing period is
   * published first. `null` when the user no longer exists.
   */
  async getNextUsageReset(userId: string): Promise<Date | null> {
    const markers = await this.getUsageMarkers(userId)
    return markers ? nextUsageReset(new Date(), markers) : null
  }

  /**
   * Restarts the monthly counters on the owner's current usage month whenever
   * the stamp is not that month's start, also when the start is earlier than the
   * stamp. Resolves `false` when there was nothing to restart.
   */
  async restartMonthlyUsage(userId: string): Promise<boolean> {
    return await this.withUsageLock(
      userId,
      async (poolTenantId) => {
        const markers = await this.getUsageMarkers(userId)
        if (!markers) {
          return false
        }
        const { usageStart } = markers
        const monthStart = usageMonth(new Date(), markers).start
        if (
          usageStart &&
          startOfMinuteUtc(usageStart).getTime() === monthStart.getTime()
        ) {
          return false
        }

        return await this.resetUsageMonth({
          userId,
          previousStart: usageStart,
          usageStart: monthStart,
          macUsed: await this.sumUsageLedger({
            userId,
            tenantId: poolTenantId,
            periodStart: monthStart,
          }),
        })
      },
      RECOUNT_LOCK_WAIT_SECONDS,
    )
  }

  /**
   * Assigns `macUsed` the ledger sum of the owner's own workspaces for the month
   * being counted, for an owner who stopped being a reseller pool. Apart from
   * the monthly reset this is the only write that lowers `macUsed`. An owner who
   * has neither a billing period nor a tenant has no ledger and keeps the count,
   * as does a tenant owner without a period whose ledger rows sum to 0.
   *
   * A sync running after a recount of a still active tenant raises the count to
   * the pool's sum again, so recount (again) once the tenant is suspended.
   */
  async recountOwnMac(userId: string): Promise<void> {
    await this.withUsageLock(
      userId,
      () => this.assignOwnMac(userId),
      RECOUNT_LOCK_WAIT_SECONDS,
    )
  }

  /** The caller holds the usage lock. */
  private async assignOwnMac(userId: string): Promise<void> {
    const markers = await this.getUsageMarkers(userId)
    if (!markers) {
      return
    }
    const { usageStart, periodStart } = markers
    // An ex-reseller on Free has no period, but their pool was counted.
    const tenant = periodStart
      ? null
      : await tenantRepository.findByOwner(userId)
    if (!(periodStart || tenant)) {
      return
    }
    const month = usageStart ?? usageMonth(new Date(), markers).start
    const macUsed = await this.sumUsageLedger({
      userId,
      tenantId: null,
      periodStart: month,
    })
    // Without a period the owner's own workspaces write no rows, so 0 can mean
    // there is no ledger at all. If the pool sums to 0 too, keep the count.
    if (
      macUsed === 0 &&
      tenant &&
      (await this.sumUsageLedger({
        userId,
        tenantId: tenant.id,
        periodStart: month,
      })) === 0
    ) {
      return
    }

    const updated = await db
      .update(userQuotaModel)
      .set({ macUsed, updatedAt: sql`CURRENT_TIMESTAMP` })
      .where(and(eq(userQuotaModel.userId, userId), sameUsageStart(usageStart)))
      .returning({ userId: userQuotaModel.userId })
    // Reset meanwhile: the new month already counts from the ledger.
    if (updated.length === 0) {
      return
    }

    const client = await cacheConnections.useExisting()
    await client.eval(
      ASSIGN_LIVE_MAC_LUA,
      1,
      this.store.liveKey(userId),
      MAC_PERIOD_FIELD,
      usageStart?.toISOString() ?? "",
      String(macUsed),
    )
    await this.store.invalidate(userId)
  }

  /**
   * One page (ordered by id, after `afterUserId`) of the rows still holding a
   * lifetime message count their plan does not cap.
   */
  async listUncappedBotMessageRows(input: {
    afterUserId: string | null
    limit: number
  }): Promise<
    {
      userId: string
      botMessagesUsed: number
      botMessagesTopUpGranted: number
    }[]
  > {
    const { userId, botMessagesUsed, botMessagesTopUpGranted } = userQuotaModel
    return await db
      .select({ userId, botMessagesUsed, botMessagesTopUpGranted })
      .from(userQuotaModel)
      .where(
        and(
          input.afterUserId ? gt(userId, input.afterUserId) : undefined,
          ...uncappedBotMessages(),
        ),
      )
      .orderBy(userId)
      .limit(input.limit)
  }

  /**
   * Zeroes `botMessagesUsed` on a row whose plan has no lifetime cap and that
   * never received a message pack; how much of a pack was used before cannot be
   * known. Resolves `false` when the row no longer qualifies.
   */
  async clearUncappedBotMessages(userId: string): Promise<boolean> {
    // The live count is dropped, not set: the next read cold-seeds it from the
    // row. Also dropped before the write, because a run that dies right after
    // the write would not list this row again.
    const client = await cacheConnections.useExisting()
    const liveKey = this.store.liveKey(userId)
    await client.hdel(liveKey, "botMessages")

    const cleared = await db
      .update(userQuotaModel)
      .set({ botMessagesUsed: 0, updatedAt: sql`CURRENT_TIMESTAMP` })
      .where(
        and(
          eq(userQuotaModel.userId, userId),
          eq(userQuotaModel.botMessagesTopUpGranted, 0),
          ...uncappedBotMessages(),
        ),
      )
      .returning({ userId: userQuotaModel.userId })
    if (cleared.length === 0) {
      return false
    }

    await client.hdel(liveKey, "botMessages")
    await this.store.invalidate(userId)
    return true
  }

  /**
   * One page (ordered by id, after `afterUserId`) of the users whose monthly
   * counters may be due for a reset or were never stamped. Read from the DB
   * because a blocked user may have no live key to walk. The conditions are a
   * superset of the reset rule, which the caller still applies.
   */
  async listUsageResetDueUserIds(input: {
    afterUserId: string | null
    limit: number
  }): Promise<string[]> {
    const {
      monthlyBotMessagesPeriodStart: stamp,
      periodStart,
      userId,
    } = userQuotaModel
    const rows = await db
      .select({ userId })
      .from(userQuotaModel)
      .where(
        and(
          input.afterUserId ? gt(userId, input.afterUserId) : undefined,
          or(
            isNull(stamp),
            sql`${stamp} + interval '1 month' <= now()`,
            // A new billing period.
            sql`date_trunc('minute', ${periodStart}) > ${stamp}`,
          ),
        ),
      )
      .orderBy(userId)
      .limit(input.limit)
    return rows.map((row) => row.userId)
  }
}

export const userQuotaService = new UserQuotaService()
