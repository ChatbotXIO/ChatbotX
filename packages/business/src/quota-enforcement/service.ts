import { macAnalyticsService, macTrackingService } from "@chatbotx.io/analytics"
import { db, type Transaction } from "@chatbotx.io/database/client"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import { distributedLock, withCache } from "@chatbotx.io/redis"
import {
  deploymentQuotaLockKey,
  deploymentQuotaService,
} from "../enterprise/license/deployment-quota.service"
import { tenantService } from "../enterprise/tenant/service"
import { logger } from "../logger"
import {
  type QuotaLevelStore,
  readQuotaMetric,
  type TeamMemberScope,
} from "../quota-shared/level-store"
import { type QuotaMetric, userQuotaService } from "../user-quota/service"
import { workspaceUsageService } from "../workspace-usage/service"
import { quotaEnforcementEnv } from "./keys"
import {
  type ConsumeLevel,
  type CreateNewContactResult,
  type MacAdmissionArgs,
  type MacAdmissionResult,
  type MacAdmissionStrategy,
  type MacAdmitter,
  type MacPostCommitArgs,
  type NewContactTransactionResult,
  type QuotaContext,
  type QuotaLevel,
  resolveLedgerMonths,
  resolveMacAdmissionPreference,
  runNewContactTransaction,
} from "./mac-admission"

// No write path here invalidates by tag — a user's tenantId is effectively
// immutable in practice (set once at signup/creation), so a short TTL alone
// bounds staleness in the rare case it's ever changed, without needing a new
// invalidation hook on every place `User.tenantId` could be written.
const USER_TENANT_ID_CACHE_TTL_SECONDS = 60

const ALL_METRICS: readonly QuotaMetric[] = [
  "workspaces",
  "channels",
  "teamMembers",
  "subAccounts",
  "contacts",
  "mac",
  "botMessages",
  "monthlyBotMessages",
]

const LOCK_TIMEOUT_SECONDS = 30
// Read on first use, not at import: t3-env refuses server variables when this
// module is imported transitively from a browser-like (jsdom) test.
let quotaEnforcementSettings: ReturnType<typeof quotaEnforcementEnv> | undefined
const getQuotaEnforcementSettings = () => {
  quotaEnforcementSettings ??= quotaEnforcementEnv()
  return quotaEnforcementSettings
}

export type { ConsumeLevel } from "./mac-admission"
export type ConsumeResult = { ok: boolean; level?: ConsumeLevel }

/** Per-metric effective usage + limit for display, matching what is enforced. */
export type QuotaUsageSummary = Record<
  QuotaMetric,
  { used: number; limit: number | null }
>

export type WorkspaceQuotaUsageSummary = Omit<
  Record<QuotaMetric, { used: number; limit: number | null }>,
  "workspaces" | "subAccounts"
> & {
  [Metric in Exclude<QuotaMetric, "workspaces" | "subAccounts">]: {
    workspaceUsed: number
    used: number
    limit: number | null
  }
}

/** `null` (unlimited) acts as +∞ when taking the tighter of two limits. */
const minRemaining = (a: number | null, b: number | null): number | null => {
  if (a === null) {
    return b
  }
  if (b === null) {
    return a
  }
  return Math.min(a, b)
}

/**
 * Quota enforcement over up to three levels, all of which must allow an action:
 *  - enterprise only: the deployment pool (`DeploymentQuota`, limits from the
 *    signed license) gates every actor first;
 *  - a sub-account's create is gated by BOTH its own `UserQuota` limit AND the
 *    pool limit, where the pool is the tenant owner's `UserQuota` row (the
 *    owner's `*Used` aggregates the whole tenant — owner's own + sub-accounts);
 *  - a reseller acting directly is gated by (and consumes) only the owner row,
 *    which IS the pool;
 *  - a root-tenant user keeps the per-user behavior on their own row.
 *
 * `tryConsume` is the DB-used atomic gate for the synchronous create paths
 * (workspaces, channels, team members). The live-counter helpers
 * (`isAtLimit`/`increment`/`getDualRemainingSlots`) serve the high-frequency
 * contact/MAC paths. Both stores stay in lockstep because every consume is
 * write-through (see `LiveCounterStore.consume`).
 */
class QuotaEnforcementService {
  private readonly macAdmitters: Record<MacAdmissionStrategy, MacAdmitter> = {
    atomic: (args) => this.admitAtomically(args),
    lock: (args) => this.admitWithLock(args),
  }

  /**
   * Resolve the owner-derived tenant for an actor and that tenant's reseller.
   * Mirrors `workspaceService.resolveTenantForOwner` (inlined to avoid a
   * circular import: workspace → quota-enforcement → workspace).
   */
  private async resolveContext(userId: string): Promise<QuotaContext> {
    const ctx = await this.resolveTenantContext(userId)
    return { ...ctx, deploymentEnabled: deploymentQuotaService.isEnabled() }
  }

  private async resolveTenantContext(userId: string): Promise<QuotaContext> {
    const creator = await withCache(
      `users:${userId}:tenant-id`,
      async () =>
        await db.query.userModel.findFirst({
          where: { id: userId },
          columns: { tenantId: true },
        }),
      { ttl: USER_TENANT_ID_CACHE_TTL_SECONDS },
    )

    let tenantId = ROOT_TENANT_ID
    if (creator && creator.tenantId !== ROOT_TENANT_ID) {
      tenantId = creator.tenantId
    } else {
      const owned = await tenantService.findByOwner(userId)
      tenantId = owned?.id ?? ROOT_TENANT_ID
    }

    if (tenantId === ROOT_TENANT_ID) {
      return { tenantId, ownerId: null }
    }
    const tenant = await tenantService.findById(tenantId)
    // A suspended (e.g. downgraded) tenant has no live pool: the ex-reseller is
    // governed as a normal root-tenant user by their own `UserQuota`, and its
    // sub-accounts are already blocked at sign-in. Mirrors the suspended-tenant
    // fallback in auth `tenant-context`.
    if (tenant?.status !== "active") {
      return { tenantId: ROOT_TENANT_ID, ownerId: null }
    }
    return { tenantId, ownerId: tenant.ownerId ?? null }
  }

  private isPooled(
    ctx: QuotaContext,
  ): ctx is { tenantId: string; ownerId: string } {
    return ctx.tenantId !== ROOT_TENANT_ID && ctx.ownerId !== null
  }

  /** Ordered quota rows affected by a consumption for this context. */
  private levelsForCtx(
    ctx: QuotaContext,
    userId: string,
  ): Omit<QuotaLevel, "quota">[] {
    // Enterprise: the license's deployment pool gates every actor first.
    const deployment: Omit<QuotaLevel, "quota">[] = ctx.deploymentEnabled
      ? [{ level: "deployment", store: deploymentQuotaService }]
      : []
    const user: Omit<QuotaLevel, "quota"> = {
      level: "user",
      store: userQuotaService.forUser(userId),
    }
    if (!this.isPooled(ctx)) {
      return [...deployment, user]
    }
    return [
      ...deployment,
      { level: "pool", store: userQuotaService.forUser(ctx.ownerId) },
      ...(userId === ctx.ownerId ? [] : [user]),
    ]
  }

  private loadLevels(ctx: QuotaContext, userId: string): Promise<QuotaLevel[]> {
    return Promise.all(
      this.levelsForCtx(ctx, userId).map(async (level) => ({
        ...level,
        quota: await level.store.getQuota(),
      })),
    )
  }

  /** The lock key that serializes check-then-consume for a resolved context. */
  private lockKeyFor(ctx: QuotaContext, userId: string, metric: QuotaMetric) {
    // One key for everyone in enterprise, never nested tenant + deployment
    // locks (the deployment pool is the widest scope, so it serializes all).
    // The deployment quota sync takes the same keys while it counts.
    if (ctx.deploymentEnabled) {
      return deploymentQuotaLockKey(metric)
    }
    return this.isPooled(ctx)
      ? `quota:${ctx.tenantId}:${metric}`
      : `quota:user:${userId}:${metric}`
  }

  /**
   * Resolve the distributed-lock key that serializes consumption of `metric`
   * at the granularity that actually gates it — the tenant pool for a pooled
   * actor, else the user. Bulk background paths (e.g. contact import) that hold
   * a lock across check + insert + increment MUST lock on this key, not on the
   * owner id: two sub-accounts under the same reseller pool have different
   * owner ids but share one pool, so an owner-keyed lock lets them both pass
   * the pool check and overrun it. Sharing this key with `tryConsume` also makes
   * the synchronous and bulk paths mutually exclusive.
   */
  async resolveQuotaLockKey(args: {
    userId: string
    metric: QuotaMetric
  }): Promise<string> {
    const ctx = await this.resolveContext(args.userId)
    return this.lockKeyFor(ctx, args.userId, args.metric)
  }

  /**
   * Atomically check + consume one unit of `metric` at both levels. Returns the
   * level that was exhausted when `ok` is `false`.
   */
  async tryConsume(args: {
    userId: string
    metric: QuotaMetric
  }): Promise<ConsumeResult> {
    const { userId, metric } = args
    const ctx = await this.resolveContext(userId)
    const levels = this.levelsForCtx(ctx, userId)

    // Serialize the check-then-consume so concurrent create requests cannot
    // both pass the gate and exceed a limit. Levels are ordered widest first
    // (deployment, pool, user); the first one without room reports itself.
    return distributedLock.runExclusive({
      key: this.lockKeyFor(ctx, userId, metric),
      timeoutInSeconds: LOCK_TIMEOUT_SECONDS,
      fn: async (): Promise<ConsumeResult> => {
        const room = await Promise.all(
          levels.map((level) => level.store.hasCapacity(metric)),
        )
        const full = levels.find((_, index) => !room[index])
        if (full) {
          return { ok: false, level: full.level }
        }
        // A later level's failure must not leave the earlier ones charged:
        // release what was consumed, newest first, then surface the error.
        const consumed: typeof levels = []
        try {
          for (const level of levels) {
            await level.store.consume(metric)
            consumed.push(level)
          }
        } catch (err) {
          for (const level of consumed.reverse()) {
            await level.store.releaseBy(metric, 1).catch((releaseErr) => {
              logger.error(
                { err: releaseErr, level: level.level, metric, userId },
                "quota: could not roll back a consumed level; it will reconcile on the next sync",
              )
            })
          }
          throw err
        }
        return { ok: true }
      },
    })
  }

  /** Live-counter at-limit check for the background/contact paths. */
  async isAtLimit(args: {
    userId: string
    metric: QuotaMetric
  }): Promise<boolean> {
    const { userId, metric } = args
    const ctx = await this.resolveContext(userId)
    const reached = await Promise.all(
      this.levelsForCtx(ctx, userId).map((level) =>
        level.store.isLimitReached(metric),
      ),
    )
    return reached.some(Boolean)
  }

  /** Increment the live counters at every applicable level. */
  async increment(args: {
    userId: string
    metric: QuotaMetric
  }): Promise<void> {
    await this.incrementBy({ ...args, count: 1 })
  }

  async incrementBy(args: {
    userId: string
    metric: QuotaMetric
    count: number
  }): Promise<void> {
    const ctx = await this.resolveContext(args.userId)
    await this.incrementByForCtx(ctx, args.userId, args.metric, args.count)
  }

  /** Release one unit at every quota level previously consumed for the actor. */
  async release(args: { userId: string; metric: QuotaMetric }): Promise<void> {
    await this.releaseBy({ ...args, count: 1 })
  }

  async releaseBy(args: {
    userId: string
    metric: QuotaMetric
    count: number
  }): Promise<void> {
    const ctx = await this.resolveContext(args.userId)
    await this.releaseByForCtx(ctx, args.userId, args.metric, args.count)
  }

  /** {@link incrementBy} body for an already-resolved context (no extra DB read). */
  private async incrementByForCtx(
    ctx: QuotaContext,
    userId: string,
    metric: QuotaMetric,
    count: number,
  ): Promise<void> {
    if (count <= 0) {
      return
    }

    // Each level is its own counter: no ordering between them.
    await this.applyToEveryLevel(ctx, userId, metric, "increment", (level) =>
      level.store.incrementBy(metric, count),
    )
  }

  /**
   * Runs `fn` on every level and waits for all of them, so one failed level
   * never abandons the others half-applied. Each rejection is logged with its
   * level, then the failures are rethrown together.
   */
  private async applyToEveryLevel(
    ctx: QuotaContext,
    userId: string,
    metric: QuotaMetric,
    action: "increment" | "release",
    fn: (level: Omit<QuotaLevel, "quota">) => Promise<void>,
  ): Promise<void> {
    const levels = this.levelsForCtx(ctx, userId)
    const results = await Promise.allSettled(levels.map((level) => fn(level)))
    const errors: unknown[] = []
    results.forEach((result, index) => {
      if (result.status === "rejected") {
        errors.push(result.reason)
        logger.error(
          { err: result.reason, level: levels[index]?.level, metric, userId },
          `Quota level ${action} failed`,
        )
      }
    })
    if (errors.length > 0) {
      throw new AggregateError(errors, `Quota ${action} failed on a level`)
    }
  }

  /** {@link releaseBy} body for an already-resolved context. */
  private async releaseByForCtx(
    ctx: QuotaContext,
    userId: string,
    metric: QuotaMetric,
    count: number,
  ): Promise<void> {
    if (count <= 0) {
      return
    }

    await this.applyToEveryLevel(ctx, userId, metric, "release", (level) =>
      level.store.releaseBy(metric, count),
    )
  }

  private async runPostCommitCounters(args: MacPostCommitArgs): Promise<void> {
    if (args.counted) {
      await macTrackingService.incrementWorkspaceMacCache(args.workspaceId, 1)
      // Display-only breakdown, mirroring the `contacts` pattern below.
      // Never let a failure here affect the authoritative MAC counters above.
      await workspaceUsageService
        .increment(args.workspaceId, "mac")
        .catch((err) => {
          logger.warn(
            { err, workspaceId: args.workspaceId },
            "workspace usage mac increment failed",
          )
        })
    }

    // Info-only total-contacts counter: every brand-new contact counts,
    // independent of the MAC period/limit. Recorded HERE so the single
    // new-contact chokepoint owns all per-new-contact metrics and no caller
    // can forget to bump `contacts` (callers previously did this by hand,
    // and the bulk-import path forgot it entirely).
    await this.incrementByForCtx(args.ctx, args.ownerId, "contacts", 1)
    // The workspace row is a display-only breakdown. Never let a failure
    // here affect the authoritative UserQuota increment above.
    await workspaceUsageService
      .increment(args.workspaceId, "contacts")
      .catch((err) => {
        logger.warn(
          { err, workspaceId: args.workspaceId },
          "workspace usage contact increment failed",
        )
      })
  }

  private admitWithLock<T>(
    args: MacAdmissionArgs<T>,
  ): Promise<MacAdmissionResult<T>> {
    return distributedLock.runExclusive({
      key: this.lockKeyFor(args.ctx, args.ownerId, "mac"),
      timeoutInSeconds: LOCK_TIMEOUT_SECONDS,
      retryTimeoutInSeconds: args.lockWaitSeconds,
      fn: async (): Promise<MacAdmissionResult<T>> => {
        // The owner's quota rows are read inside the lock, once: a rollover
        // while waiting cannot write the ledger row under the old period. The
        // remaining slots reuse those rows and add one live count per level.
        const levels = await this.loadLevels(args.ctx, args.ownerId)
        const remaining = await this.remainingSlotsOf(levels, "mac")
        if (remaining === 0) {
          return {
            ok: false,
            level: await this.macExhaustedLevelForCtx(args.ctx, args.ownerId),
          }
        }

        // The owner billing-period anchor. Without it there is no MAC period to
        // record presence against (mirrors the async tracker, which skips
        // period-less owners), but a finite `remaining` still means a configured
        // MAC limit exists and must be consumed via the live quota counter.
        const months = await resolveLedgerMonths(
          levels,
          args.ownerId,
          args.occurredAt,
        )
        const { value, counted } = await runNewContactTransaction({
          ...args,
          months,
        })

        const shouldConsumeMac = counted || (!months && remaining !== null)
        if (shouldConsumeMac) {
          // The contact is already committed: a failed counter must not make
          // the caller retry. Reconcile is the backstop.
          try {
            await this.incrementByForCtx(args.ctx, args.ownerId, "mac", 1)
          } catch (err) {
            logger.error(
              { err, workspaceId: args.workspaceId, ownerId: args.ownerId },
              "MAC increment failed after contact creation",
            )
          }
        }
        await this.runPostCommitCounters({ ...args, counted })
        return { ok: true, value }
      },
    })
  }

  private async revokeAdmissions(
    levels: QuotaLevel[],
    args: Pick<MacAdmissionArgs<unknown>, "ownerId" | "workspaceId">,
  ): Promise<void> {
    for (const level of levels.toReversed()) {
      try {
        await level.store.revokeAdmission("mac")
      } catch (err) {
        logger.warn(
          {
            err,
            level: level.level,
            ownerId: args.ownerId,
            workspaceId: args.workspaceId,
          },
          "MAC admission revoke failed",
        )
      }
    }
  }

  private async admitAtomically<T>(
    args: MacAdmissionArgs<T>,
  ): Promise<MacAdmissionResult<T>> {
    const admitted: QuotaLevel[] = []
    for (const level of args.levels) {
      let value: number | null
      try {
        value = await level.store.admit("mac", level.quota)
      } catch (err) {
        await this.revokeAdmissions(admitted, args)
        throw err
      }
      if (value === null) {
        await this.revokeAdmissions(admitted, args)
        return { ok: false, level: level.level }
      }
      admitted.push(level)
    }

    let transactionResult: NewContactTransactionResult<T>
    try {
      const months = await resolveLedgerMonths(
        args.levels,
        args.ownerId,
        args.occurredAt,
      )
      transactionResult = await runNewContactTransaction({
        ...args,
        months,
      })
    } catch (err) {
      await this.revokeAdmissions(admitted, args)
      throw err
    }

    if (transactionResult.counted) {
      try {
        for (const level of admitted) {
          await level.store.commitAdmission("mac")
        }
      } catch (err) {
        logger.error(
          { err, ownerId: args.ownerId, workspaceId: args.workspaceId },
          "MAC admission commit failed after contact creation",
        )
        // The contact exists; reconcile repairs the counter.
      }
    } else {
      await this.revokeAdmissions(admitted, args)
    }

    await this.runPostCommitCounters({
      ...args,
      counted: transactionResult.counted,
    })
    return { ok: true, value: transactionResult.value }
  }

  /**
   * Gate and create a BRAND-NEW contact against its MAC allowance.
   *
   * MAC (monthly-active-contacts) is the billing gate. Unlike the info-only
   * `contacts` metric (incremented out-of-band), a new contact is refused once
   * the gate reports the limit reached. Resetting plans use a soft cap: admit
   * atomically in Redis, create in a separate transaction, then commit or revoke
   * the slot. Lifetime / period-less owners and `QUOTA_MAC_ADMISSION=lock`
   * retain the distributed-lock path.
   *
   * The `create` callback performs the actual contact/contactInbox/conversation
   * inserts inside the provided transaction and returns the new ids. On success
   * a `ContactActiveMonthly` presence row is written in the SAME transaction so
   * the later message analytics event for this contact dedups (does not
   * double-count), and admitted user+pool MAC counters are persisted after
   * commit.
   *
   * Returns `{ ok: false, level }` (and creates nothing) when the limit is
   * reached; otherwise `{ ok: true, value }` with the callback's value.
   */
  async createNewContactWithMac<T>(args: {
    /** Workspace owner whose plan governs the MAC limit. */
    ownerId: string
    workspaceId: string
    occurredAt?: Date
    /**
     * How long to poll for the per-owner MAC lock before giving up with a
     * `LockAcquisitionError`. Defaults to the lock TTL (30s). A caller that can
     * park and retry itself cheaply (a queue job that defers on contention)
     * should pass a short wait so a losing waiter frees its worker slot
     * quickly; a synchronous caller keeps the default and waits.
     */
    lockWaitSeconds?: number
    create: (tx: Transaction) => Promise<CreateNewContactResult<T>>
  }): Promise<MacAdmissionResult<T>> {
    const { ownerId, workspaceId, create } = args
    const occurredAt = args.occurredAt ?? new Date()
    const lockWaitSeconds = args.lockWaitSeconds ?? LOCK_TIMEOUT_SECONDS
    // Resolve the owner's quota context ONCE for the whole operation and thread
    // it through the lock key, remaining check, exhaustion level, and both
    // counter increments — the new-contact path is hot (every inbound message
    // from a new contact), and re-resolving would issue 3-4 identical owner-row
    // reads, two of them inside the lock.
    const ctx = await this.resolveContext(ownerId)
    const { levels, strategy } = await resolveMacAdmissionPreference({
      preferred: getQuotaEnforcementSettings().QUOTA_MAC_ADMISSION,
      loadLevels: () => this.loadLevels(ctx, ownerId),
    })
    return this.macAdmitters[strategy]({
      ctx,
      levels,
      ownerId,
      workspaceId,
      occurredAt,
      lockWaitSeconds,
      create,
    })
  }

  /**
   * Create a brand-new contact WITHOUT consuming MAC.
   *
   * For contacts created passively (manual UI add, public-API upsert) where no
   * inbound/outbound activity has occurred yet. Unlike
   * {@link createNewContactWithMac} this applies NO MAC gate, writes NO
   * `ContactActiveMonthly` presence row (which the authoritative MAC reconcile
   * would otherwise re-sum), and does NOT increment `mac`. It only bumps the
   * info-only `contacts` metric (user+pool) plus the display-only
   * per-workspace breakdown. `contacts` is never gated, so there is no
   * remaining-slots check and no distributed lock.
   */
  async createContactWithoutMac<T>(args: {
    /** Workspace owner whose plan the `contacts` count rolls up to. */
    ownerId: string
    workspaceId: string
    create: (tx: Transaction) => Promise<T>
  }): Promise<T> {
    const { ownerId, workspaceId, create } = args

    const value = await db.transaction(async (tx) => create(tx))

    const ctx = await this.resolveContext(ownerId)
    await this.incrementByForCtx(ctx, ownerId, "contacts", 1)
    // Display-only breakdown; never let its failure affect the counter above
    // (mirrors createNewContactWithMac's own workspaceUsageService call).
    await workspaceUsageService
      .increment(workspaceId, "contacts")
      .catch((err) => {
        logger.warn(
          { err, workspaceId },
          "workspace usage contact increment failed",
        )
      })

    return value
  }

  /** {@link macExhaustedLevel} for an already-resolved context. */
  private async macExhaustedLevelForCtx(
    ctx: QuotaContext,
    userId: string,
  ): Promise<ConsumeLevel> {
    for (const level of this.levelsForCtx(ctx, userId)) {
      if (level.level !== "user" && (await level.store.isLimitReached("mac"))) {
        return level.level
      }
    }
    return "user"
  }

  /**
   * Read-only, DB-used at-limit check for a single metric, combining the levels
   * that apply to the actor. Used by non-consuming gates (e.g. issuing an
   * invitation) and the UI. Does not touch any counter.
   */
  async hasReachedLimit(args: {
    userId: string
    metric: QuotaMetric
  }): Promise<boolean> {
    const ctx = await this.resolveContext(args.userId)
    return this.atLimitForMetric(ctx, args.userId, args.metric)
  }

  /**
   * Read-only check for whether `additionalCount` more team members (e.g. an
   * owner plus N members created together by the admin console's "create
   * workspace for an owner" flow) still fit under the `teamMembers` limit —
   * shares `atLimitForMetric`'s pool/user resolution via `anyLevelAtLimit`,
   * generalized from a single reached/not-reached unit to a batch of more
   * than one pending insert. Read-only; does not touch any counter.
   */
  async hasRoomForTeamMembers(args: {
    userId: string
    additionalCount: number
  }): Promise<boolean> {
    const ctx = await this.resolveContext(args.userId)
    return !(await this.anyLevelAtLimit(ctx, args.userId, (store, scope) =>
      store.isTeamMemberLimitReached(scope, args.additionalCount),
    ))
  }

  private atLimitForMetric(
    ctx: QuotaContext,
    userId: string,
    metric: QuotaMetric,
  ): Promise<boolean> {
    return this.anyLevelAtLimit(ctx, userId, (store, scope) =>
      metric === "teamMembers"
        ? store.isTeamMemberLimitReached(scope)
        : store.isLimitReached(metric),
    )
  }

  /**
   * Pool/user branching shared by `atLimitForMetric` and
   * `hasRoomForTeamMembers`: a reseller acting directly is governed only by
   * their own pool row; everyone else is governed by their own user row,
   * and — if pooled — also by the tenant pool row once the user row passes.
   * `atLimit(store, scope)` resolves one level to reached/not-reached.
   */
  private async anyLevelAtLimit(
    ctx: QuotaContext,
    userId: string,
    atLimit: (
      store: QuotaLevelStore,
      scope: TeamMemberScope,
    ) => Promise<boolean>,
  ): Promise<boolean> {
    if (
      ctx.deploymentEnabled &&
      (await atLimit(deploymentQuotaService, { deployment: true }))
    ) {
      return true
    }

    const pooled = this.isPooled(ctx)
    if (pooled && userId === ctx.ownerId) {
      // Reseller acting directly: only the pool (owner row) governs.
      return atLimit(userQuotaService.forUser(ctx.ownerId), {
        pool: { ownerId: ctx.ownerId, tenantId: ctx.tenantId },
      })
    }

    const userFull = await atLimit(userQuotaService.forUser(userId), {
      ownerId: userId,
    })
    if (!pooled) {
      return userFull
    }
    if (userFull) {
      return true
    }
    return atLimit(userQuotaService.forUser(ctx.ownerId as string), {
      pool: { ownerId: ctx.ownerId as string, tenantId: ctx.tenantId },
    })
  }

  /** Tighter of the user and pool remaining slots (`null` = unlimited). */
  async getDualRemainingSlots(args: {
    userId: string
    metric: QuotaMetric
  }): Promise<number | null> {
    const ctx = await this.resolveContext(args.userId)
    return this.dualRemainingSlotsForCtx(ctx, args.userId, args.metric)
  }

  /** {@link getDualRemainingSlots} body for an already-resolved context. */
  private dualRemainingSlotsForCtx(
    ctx: QuotaContext,
    userId: string,
    metric: QuotaMetric,
  ): Promise<number | null> {
    return this.remainingSlotsOf(this.levelsForCtx(ctx, userId), metric)
  }

  /**
   * Tightest remaining slots across `levels`. A level that carries its loaded
   * `quota` is not re-read from the row cache.
   */
  private async remainingSlotsOf(
    levels: (Omit<QuotaLevel, "quota"> & Partial<Pick<QuotaLevel, "quota">>)[],
    metric: QuotaMetric,
  ): Promise<number | null> {
    const remaining = await Promise.all(
      levels.map((level) => level.store.getRemainingSlots(metric, level.quota)),
    )
    return remaining.reduce(minRemaining, null)
  }

  /**
   * Per-metric effective `{ used, limit }` for the usage display, picking the
   * same level the gating uses so the numbers match what is enforced:
   * - reseller acting directly → the pooled aggregate vs. their plan limit;
   * - sub-account / root-tenant user → their own `UserQuota` (a sub-account's
   *   pool ceiling is enforced server-side but other tenants' usage is not
   *   disclosed here).
   */
  async getUsageSummary(userId: string): Promise<QuotaUsageSummary> {
    const ctx = await this.resolveContext(userId)

    if (this.isPooled(ctx) && userId === ctx.ownerId) {
      // Reseller acting directly: the owner's `UserQuota` row IS the pool. The
      // `teamMembers` usage is live from its source tables; other metrics use
      // their near-real-time counters, while all limits come from the owner row.
      const [liveUsed, ownerQuota, teamMembersUsed] = await Promise.all([
        userQuotaService.getLiveUsage(ctx.ownerId),
        userQuotaService.getForUser(ctx.ownerId),
        userQuotaService.countDistinctTeamMembersForPool(
          ctx.ownerId,
          ctx.tenantId,
        ),
      ])
      return Object.fromEntries(
        ALL_METRICS.map((metric) => [
          metric,
          {
            used: metric === "teamMembers" ? teamMembersUsed : liveUsed[metric],
            limit: readQuotaMetric(ownerQuota, metric).limit,
          },
        ]),
      ) as QuotaUsageSummary
    }

    // `teamMembers` is read live from its source tables; the other `used` values
    // come from near-real-time counters. Limits come from the cached quota row.
    const [liveUsed, quota, teamMembersUsed] = await Promise.all([
      userQuotaService.getLiveUsage(userId),
      userQuotaService.getForUser(userId),
      userQuotaService.countDistinctTeamMembersForOwner(userId),
    ])
    return Object.fromEntries(
      ALL_METRICS.map((metric) => [
        metric,
        {
          used: metric === "teamMembers" ? teamMembersUsed : liveUsed[metric],
          limit: readQuotaMetric(quota, metric).limit,
        },
      ]),
    ) as QuotaUsageSummary
  }

  /**
   * Adds this workspace's display-only contribution to the unchanged,
   * enforcement-authoritative account summary. WorkspaceUsage is never read by
   * a limit or consumption path.
   */
  async getWorkspaceUsageSummary(args: {
    userId: string
    workspaceId: string
  }): Promise<WorkspaceQuotaUsageSummary> {
    const [summary, workspaceUsage, macUsed] = await Promise.all([
      this.getUsageSummary(args.userId),
      workspaceUsageService.getUsage(args.workspaceId),
      macAnalyticsService.getActiveContactCountByWorkspaceId({
        workspaceId: args.workspaceId,
      }),
    ])

    return {
      contacts: {
        ...summary.contacts,
        workspaceUsed: workspaceUsage.contactsUsed,
      },
      channels: {
        ...summary.channels,
        workspaceUsed: workspaceUsage.channelsUsed,
      },
      teamMembers: {
        ...summary.teamMembers,
        workspaceUsed: workspaceUsage.teamMembersUsed,
      },
      botMessages: {
        ...summary.botMessages,
        workspaceUsed: workspaceUsage.botMessagesUsed,
      },
      // Reads straight from the `WorkspaceMac` ledger rather than
      // `workspaceUsage.macUsed`, even though both are grounded from the same
      // source by the scheduled reconcile: this DB read is always fresh, while
      // `workspaceUsage.macUsed` is a Redis-cached mirror that only advances
      // when every MAC write-through succeeds. `macUsed` still gets written
      // (mirrors `contactsUsed`'s pattern) for callers that want the counter
      // shape without an extra `@chatbotx.io/analytics` round-trip.
      mac: { ...summary.mac, workspaceUsed: macUsed },
      // The monthly account total intentionally reuses the lifetime
      // per-workspace bot-message count as its display-only contribution.
      monthlyBotMessages: {
        ...summary.monthlyBotMessages,
        workspaceUsed: workspaceUsage.botMessagesUsed,
      },
    }
  }

  /**
   * Per-metric at-limit booleans for the UI (live-counter based, matching both
   * the enforcement gates and the sidebar usage display). Combines both levels
   * for a customer; pool-only for a reseller; user-only for a root-tenant user.
   */
  async getAtLimitMap(userId: string): Promise<Record<QuotaMetric, boolean>> {
    const ctx = await this.resolveContext(userId)

    const entries = await Promise.all(
      ALL_METRICS.filter((metric) => metric !== "subAccounts").map(
        async (metric): Promise<[QuotaMetric, boolean]> => [
          metric,
          await this.atLimitForMetric(ctx, userId, metric),
        ],
      ),
    )

    // `subAccounts` is owner-only and read by nobody here; skip its Redis check.
    return {
      ...Object.fromEntries(entries),
      subAccounts: false,
    } as Record<QuotaMetric, boolean>
  }
}

export const quotaEnforcementService = new QuotaEnforcementService()
