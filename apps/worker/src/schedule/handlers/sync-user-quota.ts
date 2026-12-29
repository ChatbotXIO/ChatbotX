import { macRepository } from "@chatbotx.io/analytics"
import { isUsageResetDue, usageMonth } from "@chatbotx.io/analytics/mac-period"
import {
  isBillingEnabled,
  parseLiveCount,
  tenantService,
  userQuotaService,
  userService,
  WORKSPACE_USAGE_LABEL,
  workspaceUsageService,
} from "@chatbotx.io/business"
import { isForeignKeyViolationError } from "@chatbotx.io/database/client"
import { cacheConnections, isLockAcquisitionError } from "@chatbotx.io/redis"
import { liveKeyFor, USER_QUOTA_LABEL } from "@chatbotx.io/utils"
import { logger } from "../../lib/logger"

// Derived from the shared key builder so the reconcile walks exactly the keys
// the UserQuotaService writes (`liveKeyFor(label, "")` → `${label}-live:`).
const LIVE_KEY_PREFIX = liveKeyFor(USER_QUOTA_LABEL, "")
/** Users read from the DB per page of the usage reset walk, and per run. */
const USAGE_RESET_PAGE_SIZE = 500
const USAGE_RESET_RUN_CAP = 5000

type CacheClient = Awaited<ReturnType<typeof cacheConnections.useExisting>>

export const syncUserQuota = async (): Promise<void> => {
  // Quota reconciliation only matters when billing is on.
  if (!(await isBillingEnabled())) {
    logger.debug("user-quota: billing disabled, skipping sync")
    return
  }

  const client = await cacheConnections.useExisting()

  await reconcileWorkspaceUsage(client)

  // SCAN instead of KEYS to avoid blocking Redis on large key sets
  const userIds: string[] = []
  let cursor = "0"
  do {
    const [nextCursor, keys] = await client.scan(
      cursor,
      "MATCH",
      `${LIVE_KEY_PREFIX}*`,
      "COUNT",
      100,
    )
    cursor = nextCursor
    for (const key of keys) {
      userIds.push(key.slice(LIVE_KEY_PREFIX.length))
    }
  } while (cursor !== "0")

  // Union in active reseller owner IDs from DB so cold owners (no Redis live
  // key yet, or key expired) are always walked — their pool counters must be
  // reconciled even before any sub-account activity warms the live-counter key.
  const activeOwnerIds = await tenantService.listActiveOwnerIds()
  // A user blocked at a monthly limit may have no live key either.
  const resetDueIds = await listUsageResetDue()
  const allUserIds = [
    ...new Set([...userIds, ...activeOwnerIds, ...resetDueIds]),
  ]

  if (allUserIds.length === 0) {
    return
  }

  logger.info(
    { count: allUserIds.length },
    "user-quota: syncing quota for users",
  )

  // Process in batches to avoid overwhelming the DB
  const BATCH_SIZE = 50
  for (let i = 0; i < allUserIds.length; i += BATCH_SIZE) {
    const batch = allUserIds.slice(i, i + BATCH_SIZE)

    // A live-counter key can outlive the user it belonged to: deleting a User
    // cascades its `UserQuota` row but not the Redis key. Reconciling such a
    // ghost id would violate the `UserQuota → User` foreign key on every run, so
    // filter the batch against the User table (one indexed lookup per 50 ids)
    // and drop the stale keys instead of walking them again.
    const existingIds = new Set(
      await userService.listExistingIds({ ids: batch }),
    )

    await Promise.all(
      batch
        .filter((id) => !existingIds.has(id))
        .map((id) => userQuotaService.clearLiveCounters(id)),
    )

    await Promise.all(
      batch.filter((id) => existingIds.has(id)).map(reconcileUser),
    )
  }
}

const listUsageResetDue = async (): Promise<string[]> => {
  const userIds: string[] = []
  while (userIds.length < USAGE_RESET_RUN_CAP) {
    const page = await userQuotaService.listUsageResetDueUserIds({
      afterUserId: userIds.at(-1) ?? null,
      limit: USAGE_RESET_PAGE_SIZE,
    })
    userIds.push(...page)
    if (page.length < USAGE_RESET_PAGE_SIZE) {
      return userIds
    }
  }
  logger.warn(
    { cap: USAGE_RESET_RUN_CAP },
    "user-quota: usage reset walk capped, the rest waits for a later run",
  )
  return userIds
}

/**
 * Re-ground the display-only WorkspaceUsage breakdown from its source tables.
 * Bot messages intentionally remain untouched because their account-level
 * counterpart is also write-through-only.
 */
export const reconcileWorkspaceUsage = async (
  client: CacheClient,
): Promise<void> => {
  try {
    const [
      {
        workspaceIds,
        contactsByWorkspace,
        channelsByWorkspace,
        membersByWorkspace,
      },
      macCounts,
    ] = await Promise.all([
      workspaceUsageService.loadReconcileCounts(),
      macRepository.getActiveContactCountsByWorkspaceIds(),
    ])

    const BATCH_SIZE = 50
    for (let i = 0; i < workspaceIds.length; i += BATCH_SIZE) {
      const batch = workspaceIds.slice(i, i + BATCH_SIZE)
      await Promise.all(
        batch.map(async (workspaceId) => {
          const contactsUsed = contactsByWorkspace.get(workspaceId) ?? 0
          const channelsUsed = channelsByWorkspace.get(workspaceId) ?? 0
          const teamMembersUsed = membersByWorkspace.get(workspaceId) ?? 0
          const macUsed = macCounts.get(workspaceId) ?? 0

          await workspaceUsageService.upsertReconciled({
            workspaceId,
            contactsUsed,
            channelsUsed,
            teamMembersUsed,
            macUsed,
          })

          await client.hset(
            liveKeyFor(WORKSPACE_USAGE_LABEL, workspaceId),
            "contacts",
            String(contactsUsed),
            "channels",
            String(channelsUsed),
            "teamMembers",
            String(teamMembersUsed),
            "mac",
            String(macUsed),
          )
          await workspaceUsageService.invalidate(workspaceId)
        }),
      )
    }
  } catch (err) {
    logger.error({ err }, "workspace-usage: failed to reconcile usage")
  }
}

export const reconcileUser = async (userId: string): Promise<void> => {
  try {
    // A reseller owner's `UserQuota` row IS the tenant pool: reconcile it from
    // the whole-tenant aggregate (own resources carry the reseller tenantId too,
    // so they're already included) instead of the per-owner self-count below. A
    // suspended tenant falls through to the per-user path (ex-reseller governed
    // as a normal root-tenant user), mirroring the enforcement fallback.
    // This cached status only picks the path; the locked steps read it again.
    const ownedTenant = await tenantService.findByOwner(userId)

    if (ownedTenant?.status === "active") {
      await userQuotaService.reconcileOwnerPoolUsage(userId, ownedTenant.id)
    } else {
      // Authoritative current counts assigned directly (not GREATEST) so
      // removing contacts/team members/workspaces/channels frees quota.
      await userQuotaService.reconcileUserSelfUsage(userId)
    }

    await userQuotaService.withUsageLock(userId, (poolTenantId) =>
      reconcileUsageMonth(userId, poolTenantId),
    )

    await userQuotaService.invalidate(userId)
  } catch (err) {
    // A user deleted between the existence filter and this upsert races the
    // `UserQuota → User` foreign key (covers both the per-user insert and the
    // owner-pool insert). Treat it as a benign skip: clear the stale live key so
    // the next run doesn't walk the ghost again, and don't raise an error.
    if (isForeignKeyViolationError(err, "UserQuota_userId_User_id_fkey")) {
      await userQuotaService.clearLiveCounters(userId)
      logger.info(
        { userId },
        "user-quota: skipped reconcile for a user that no longer exists",
      )
      return
    }
    if (isLockAcquisitionError(err)) {
      logger.warn(
        { err, userId },
        "user-quota: usage lock busy, skipped until the next sync",
      )
      return
    }
    logger.error({ err, userId }, "user-quota: failed to reconcile user quota")
  }
}

/**
 * Keeps the monthly counters (`macUsed`, `monthlyBotMessagesUsed` and
 * `monthlyAiCreditsUsed`, which has no live counter) on the current usage month
 * (see `usageMonth`), for every plan type and for reseller pools:
 *   - never stamped          → stamp, keeping the counts;
 *   - reset due              → restart all (`macUsed` from the ledger);
 *   - live stamp differs     → the DB wins for both live counters;
 *   - otherwise              → reconcile the MAC count.
 *
 * Runs inside `userQuotaService.withUsageLock`.
 */
const reconcileUsageMonth = async (
  userId: string,
  poolTenantId: string | null,
): Promise<void> => {
  // Redis first: a reset seen on the live hash is then also in the DB read.
  const live = await userQuotaService.getLiveMacState(userId)
  const markers = await userQuotaService.getUsageMarkers(userId)
  if (!markers) {
    await userQuotaService.clearLiveCounters(userId)
    logger.info(
      { userId },
      "user-quota: skipped reconcile for a user that no longer exists",
    )
    return
  }

  const { usageStart, periodStart } = markers
  const now = new Date()
  const month = usageMonth(now, markers)
  const sumLedger = (monthStart: Date): Promise<number> =>
    userQuotaService.sumUsageLedger({
      userId,
      tenantId: poolTenantId,
      periodStart: monthStart,
    })

  if (!usageStart) {
    await userQuotaService.stampUsageMonth(userId, month.start)
    await adoptLiveCounter({
      userId,
      liveStamp: live.stamp,
      dbMacUsed: markers.macUsed,
      usageStart: month.start,
    })
    return
  }

  const monthStart = month.start
  if (isUsageResetDue({ now, monthStart, stamp: usageStart, periodStart })) {
    const reset = await userQuotaService.resetUsageMonth({
      userId,
      previousStart: usageStart,
      usageStart: monthStart,
      macUsed: await sumLedger(monthStart),
    })
    if (reset) {
      logger.info(
        { userId, previousStart: usageStart, usageStart: monthStart },
        "user-quota: monthly usage reset",
      )
    }
    return
  }

  const periodIso = usageStart.toISOString()
  if (live.stamp === null) {
    await adoptLiveCounter({
      userId,
      liveStamp: live.stamp,
      dbMacUsed: markers.macUsed,
      usageStart,
    })
    return
  }

  if (live.stamp !== periodIso) {
    logger.info(
      { userId, liveStamp: live.stamp, usageStart },
      "user-quota: live usage counters restored from the database",
    )
    await userQuotaService.replaceLiveUsage({
      userId,
      expectedStamp: live.stamp,
      usageStart,
      macUsed: markers.macUsed,
      monthlyBotMessagesUsed: markers.monthlyBotMessagesUsed,
    })
    return
  }

  // The retained ledger is durable billing evidence: it may repair a lost
  // increment, but never lowers usage.
  const ledgerMac = await sumLedger(usageStart)
  await userQuotaService.raiseLiveMac({
    userId,
    value: Math.max(ledgerMac, markers.macUsed),
    periodIso,
  })
  await userQuotaService.raiseMacUsed({
    userId,
    value: ledgerMac,
    usageStart,
  })
}

/**
 * Live increments (`mac-tracking`) use a raw HINCRBY that never stamps the
 * month, so an unstamped counter is adopted into the current month and
 * snapshotted into the DB rather than wiped.
 */
const adoptLiveCounter = async (input: {
  userId: string
  liveStamp: string | null
  dbMacUsed: number
  usageStart: Date
}): Promise<void> => {
  const { userId, liveStamp, dbMacUsed, usageStart } = input
  const liveMacRaw = await userQuotaService.adoptLiveUsage({
    userId,
    expectedStamp: liveStamp,
    usageStart,
  })
  // A corrupt (non-numeric) live field is never persisted.
  const liveMac = parseLiveCount(liveMacRaw)
  if (liveMac !== null && liveMac !== dbMacUsed) {
    await userQuotaService.raiseMacUsed({
      userId,
      value: liveMac,
      usageStart,
    })
  }
}
