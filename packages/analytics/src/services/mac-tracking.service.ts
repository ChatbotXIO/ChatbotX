import { and, type DatabaseClient, db, eq } from "@chatbotx.io/database/client"
import { deploymentQuotaRepository } from "@chatbotx.io/database/repositories/deployment-quota"
import {
  tenantModel,
  userModel,
  userQuotaModel,
  workspaceMemberModel,
} from "@chatbotx.io/database/schema"
import {
  type BloomFilter,
  bloomFilter,
  cacheConnections,
  distributedStore,
} from "@chatbotx.io/redis"
import {
  DEPLOYMENT_QUOTA_ID,
  DEPLOYMENT_QUOTA_LABEL,
  DEPLOYMENT_QUOTA_PERIOD_FIELD,
  LIVE_COUNTER_APPLY_CODES,
  LIVE_COUNTER_APPLY_LUA,
  LIVE_COUNTER_OPS,
  liveKeyFor,
  USER_QUOTA_LABEL,
} from "@chatbotx.io/utils"
import { logger } from "../lib/logger"
import {
  calcEndOfDayTtl,
  type LedgerMonths,
  ledgerMonths,
  ledgerWindows,
  secondsUntilEndOfHour,
  truncateHourInTimezone,
  type UsageAccount,
  utcMonthStart,
  workspaceMacCacheKey,
} from "../lib/mac-period"
import {
  type CountDelta,
  type HourlyPresenceRow,
  macRepository,
  type PreparedRow,
  type WorkspaceMacDelta,
  workspaceMacKey,
} from "../repositories/postgres/mac.repository"
import {
  MAC_EVENT_TYPE_CODE,
  type MacInputEvent,
  type MacMessageInPayload,
  type MacMessageOutPayload,
} from "../schemas/mac"

const DEFAULT_TIMEZONE = "UTC"

function coerceOccurredAt(value: unknown): Date {
  const date = value instanceof Date ? value : new Date(value as string)
  if (Number.isNaN(date.getTime())) {
    logger.warn(
      { value },
      "[MacTrackingService] invalid occurredAt, falling back to now()",
    )
    return new Date()
  }
  return date
}

const BLOOM_FILTER_MINUTE_BUFFER_SECONDS = 60
const BLOOM_FILTER_HOUR_BUFFER_SECONDS = 120
const BLOOM_FILTER_CAPACITY = 1_000_000
const HOURLY_BLOOM_FILTER_CAPACITY = 100_000
const BLOOM_FILTER_ERROR_RATE = 0.001
const MAC_LIVE_FIELD = "mac"

/**
 * Self-hosted enterprise deployments have no per-user billing period: MAC is
 * metered per UTC calendar month against the `DeploymentQuota` row, whose
 * limits come from the signed license. Read from env so this package stays free of
 * the business package's edition helpers.
 */
const isEnterpriseEdition = (): boolean =>
  process.env.NEXT_PUBLIC_EDITION === "enterprise"

type QuotaContext = {
  userId: string
  account: UsageAccount
  /** The reseller's account when the owner is their sub-account. */
  pool: UsageAccount | null
  /**
   * `false` for the placeholder synthesized for an enterprise owner without a
   * `UserQuota` period: the owner is metered at the deployment level only,
   * so no per-user live counter is kept for them.
   */
  ownerMetered: boolean
}

type CachedAccount = {
  periodStart: string | null
  periodEnd: string | null
  createdAt: string
  usageStart: string | null
}

type QuotaContextCacheValue = {
  userId: string
  account: CachedAccount
  pool: CachedAccount | null
}

type DraftRow = Omit<PreparedRow, "workspaceMacId">
type DraftEvent = Omit<DraftRow, "periodStart" | "periodEnd"> & {
  months: LedgerMonths
}

const toCachedAccount = (account: UsageAccount): CachedAccount => ({
  periodStart: account.periodStart?.toISOString() ?? null,
  periodEnd: account.periodEnd?.toISOString() ?? null,
  createdAt: account.createdAt.toISOString(),
  usageStart: account.usageStart?.toISOString() ?? null,
})

const fromCachedAccount = (account: CachedAccount): UsageAccount => ({
  periodStart: account.periodStart ? new Date(account.periodStart) : null,
  periodEnd: account.periodEnd ? new Date(account.periodEnd) : null,
  createdAt: new Date(account.createdAt),
  usageStart: account.usageStart ? new Date(account.usageStart) : null,
})

/** A pool row ends where it starts (see `ledgerWindows`). */
const isOwnerRow = (row: PreparedRow): boolean =>
  row.periodEnd > row.periodStart
type ResolvedOutPayload = {
  payload: MacMessageOutPayload
  contactInboxId: string
  inboxId: string
}

function quotaContextCacheKey(workspaceId: string): string {
  // v2: entries carry whole usage accounts; older ones must not be read.
  return `mac:ctx:v2:ws:${workspaceId}`
}

function formatMinuteBucket(date: Date): string {
  return date.toISOString().slice(0, 16).replace(/[-T:]/g, "")
}

function calcBloomFilterTtl(now: Date): number {
  const secondsUntilNextMinute = 60 - now.getUTCSeconds()
  return secondsUntilNextMinute + BLOOM_FILTER_MINUTE_BUFFER_SECONDS
}

export class MacTrackingService {
  private bloomFilterInstance: BloomFilter = bloomFilter

  setBloomFilter(filter: BloomFilter): void {
    this.bloomFilterInstance = filter
  }

  /**
   * Resolve missing outbound `inboxId` values from ContactInbox so legacy
   * message:sent events already queued in Redis are recovered instead of
   * dropped or written with an undefined NOT NULL column.
   */
  private async resolveInboxIds(
    contexts: { contactInboxId?: string; inboxId?: string }[],
  ): Promise<Map<string, string>> {
    const inboxIdByContactInbox = new Map<string, string>()
    const missing = new Set<string>()

    for (const { contactInboxId, inboxId } of contexts) {
      if (!contactInboxId) {
        continue
      }
      if (inboxId) {
        inboxIdByContactInbox.set(contactInboxId, inboxId)
      } else {
        missing.add(contactInboxId)
      }
    }

    for (const contactInboxId of inboxIdByContactInbox.keys()) {
      missing.delete(contactInboxId)
    }
    if (missing.size === 0) {
      return inboxIdByContactInbox
    }

    const fetched = await macRepository.getInboxIdsByContactInboxIds(
      Array.from(missing),
    )
    for (const [contactInboxId, inboxId] of fetched) {
      inboxIdByContactInbox.set(contactInboxId, inboxId)
      missing.delete(contactInboxId)
    }

    if (missing.size > 0) {
      logger.warn(
        { contactInboxIds: Array.from(missing) },
        "[MacTrackingService] dropped events with unresolvable inboxId",
      )
    }

    return inboxIdByContactInbox
  }

  private async resolveOutPayloads(
    payloads: MacMessageOutPayload[],
  ): Promise<ResolvedOutPayload[]> {
    if (payloads.length === 0) {
      return []
    }

    const inboxIdByContactInbox = await this.resolveInboxIds(
      payloads.map((payload) => payload.context),
    )

    const resolved: ResolvedOutPayload[] = []
    for (const payload of payloads) {
      const { contactInboxId } = payload.context
      const inboxId = contactInboxId
        ? inboxIdByContactInbox.get(contactInboxId)
        : undefined
      if (contactInboxId && inboxId) {
        resolved.push({ payload, contactInboxId, inboxId })
      }
    }

    return resolved
  }

  /**
   * Returns the per-workspace MAC count actually persisted this call (post
   * dedup), so callers outside this package (the worker's message listener)
   * can mirror the delta onto `WorkspaceUsage.macUsed` without duplicating
   * the dedup/period-anchoring logic that lives in {@link track}.
   */
  async trackMessageOut(
    payloads: MacMessageOutPayload[],
  ): Promise<Map<string, number>> {
    const resolved = await this.resolveOutPayloads(payloads)
    if (resolved.length === 0) {
      return new Map()
    }

    const events: MacInputEvent[] = resolved.map(
      ({ payload, contactInboxId, inboxId }) => ({
        workspaceId: payload.context.workspaceId,
        contactId: payload.context.contactId,
        contactInboxId,
        inboxId,
        eventType: "message_out",
        occurredAt: coerceOccurredAt(payload.occurredAt),
        sourceId: payload.action.sourceId ?? payload.action.messageId,
      }),
    )
    return await this.track(events)
  }

  /** See {@link trackMessageOut} for the return value's purpose. */
  async trackMessageIn(
    payloads: MacMessageInPayload[],
  ): Promise<Map<string, number>> {
    if (payloads.length === 0) {
      return new Map()
    }

    const events: MacInputEvent[] = []
    for (const payload of payloads) {
      events.push({
        workspaceId: payload.workspaceId,
        contactId: payload.contactId,
        contactInboxId: payload.contactInboxId,
        inboxId: payload.inboxId,
        eventType: "message_in",
        occurredAt: coerceOccurredAt(payload.occurredAt),
        sourceId: payload.sourceId ?? undefined,
      })
    }
    return await this.track(events)
  }

  async trackMessageOutHourly(payloads: MacMessageOutPayload[]): Promise<void> {
    try {
      const resolved = await this.resolveOutPayloads(payloads)
      if (resolved.length === 0) {
        return
      }

      const rows: HourlyPresenceRow[] = resolved.map(
        ({ payload, contactInboxId, inboxId }) => ({
          workspaceId: payload.context.workspaceId,
          contactId: payload.context.contactId,
          contactInboxId,
          inboxId,
          hourBucket: truncateHourInTimezone(
            coerceOccurredAt(payload.occurredAt),
            DEFAULT_TIMEZONE,
          ),
        }),
      )

      await this.recordHourlyPresence(rows)
    } catch (error) {
      logger.warn(
        { err: error },
        "[MacTrackingService] hourly outgoing activity tracking failed",
      )
    }
  }

  async trackMessageInHourly(payloads: MacMessageInPayload[]): Promise<void> {
    try {
      const rows = payloads.map((payload) => {
        const occurredAt = coerceOccurredAt(payload.occurredAt)
        return {
          workspaceId: payload.workspaceId,
          contactId: payload.contactId,
          contactInboxId: payload.contactInboxId,
          inboxId: payload.inboxId,
          hourBucket: truncateHourInTimezone(occurredAt, DEFAULT_TIMEZONE),
        }
      })

      await this.recordHourlyPresence(rows)
    } catch (error) {
      logger.warn(
        { err: error },
        "[MacTrackingService] hourly incoming activity tracking failed",
      )
    }
  }

  /**
   * Synchronously claim one monthly-active-contact slot for a *brand-new*
   * contact at creation time, inside the caller's transaction. This is the
   * write-time half of MAC enforcement: it records the same
   * `ContactActiveMonthly` + `ContactActiveHourly` presence rows and
   * `WorkspaceMac` rollup that the async `trackMessageIn`/`trackMessageOut`
   * (+ hourly) path would, so a later `message:received`/`message:sent`
   * event for this same contact dedups via `onConflictDoNothing` and does
   * NOT double-count.
   *
   * Returns `{ counted: true }` only when a presence row was newly inserted.
   * Because the contact (and its `contactInbox`) is brand-new, a conflict
   * should not occur; the guard is purely defensive. Does NOT touch the
   * user/pool live quota counters — that is the caller's responsibility
   * (`quotaEnforcementService.incrementBy`), which also handles tenancy.
   */
  async claimNewActiveContact(
    input: {
      workspaceId: string
      contactId: string
      contactInboxId: string
      inboxId: string
      /** The ledger rows to write (see `ledgerMonths`). */
      months: LedgerMonths
      occurredAt: Date
    },
    tx: DatabaseClient = db,
  ): Promise<{ counted: boolean }> {
    const { counted } = await this.claimNewActiveContacts(
      {
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
        months: input.months,
        occurredAt: input.occurredAt,
        contacts: [
          { contactId: input.contactId, contactInboxId: input.contactInboxId },
        ],
      },
      tx,
    )
    return { counted: counted > 0 }
  }

  /**
   * Batch variant of {@link claimNewActiveContact} for bulk creation (e.g.
   * contact import): records the `ContactActiveMonthly` + `ContactActiveHourly`
   * presence rows and the `WorkspaceMac` rollup for many brand-new contacts of
   * one workspace in a single round-trip, inside the caller's transaction.
   * Returns the number of monthly presence rows newly inserted
   * (`onConflictDoNothing` dedups any already active this period). Keeps the
   * import-created contacts in the same ledger the quota reconcile derives
   * `macUsed` from.
   */
  async claimNewActiveContacts(
    input: {
      workspaceId: string
      inboxId: string
      /** The ledger rows to write (see `ledgerMonths`). */
      months: LedgerMonths
      occurredAt: Date
      contacts: { contactId: string; contactInboxId: string }[]
    },
    tx: DatabaseClient = db,
  ): Promise<{ counted: number }> {
    if (input.contacts.length === 0) {
      return { counted: 0 }
    }

    const windows = ledgerWindows(input.months)
    const macIdByKey = await macRepository.ensureWorkspaceMac(
      windows.map(({ start, end }) => ({
        workspaceId: input.workspaceId,
        periodStart: start,
        periodEnd: end,
      })),
      tx,
    )

    const hourBucket = truncateHourInTimezone(
      input.occurredAt,
      DEFAULT_TIMEZONE,
    )
    const rows: PreparedRow[] = windows.flatMap(({ start, end }) => {
      const workspaceMacId = macIdByKey.get(
        workspaceMacKey(input.workspaceId, start, end),
      )
      if (!workspaceMacId) {
        return []
      }
      return input.contacts.map((contact) => ({
        workspaceId: input.workspaceId,
        contactId: contact.contactId,
        contactInboxId: contact.contactInboxId,
        inboxId: input.inboxId,
        eventType: MAC_EVENT_TYPE_CODE.message_in,
        occurredAt: input.occurredAt,
        hourBucket,
        periodStart: start,
        periodEnd: end,
        workspaceMacId,
      }))
    })
    if (rows.length === 0) {
      return { counted: 0 }
    }

    const deltas = await macRepository.upsertMonthlyPresence(rows, tx)

    await macRepository.upsertHourlyPresence(
      input.contacts.map((contact) => ({
        workspaceId: input.workspaceId,
        contactId: contact.contactId,
        contactInboxId: contact.contactInboxId,
        inboxId: input.inboxId,
        hourBucket,
      })),
      tx,
    )

    if (deltas.length === 0) {
      return { counted: 0 }
    }

    await macRepository.addWorkspaceMacCount(
      deltas.map((delta) => ({ id: delta.workspaceMacId, count: delta.count })),
      tx,
    )

    const ownerMacIds = new Set(
      rows.filter(isOwnerRow).map((row) => row.workspaceMacId),
    )
    return {
      counted: deltas
        .filter((delta) => ownerMacIds.has(delta.workspaceMacId))
        .reduce((sum, delta) => sum + delta.count, 0),
    }
  }

  /**
   * Bump the workspace-level MAC display cache by `delta`, mirroring the
   * async path's `incrementCaches`. Best-effort: a failure only makes the
   * analytics display briefly stale until its end-of-day TTL or the next
   * event, since the durable `WorkspaceMac.macCount` was already updated.
   */
  async incrementWorkspaceMacCache(
    workspaceId: string,
    delta: number,
  ): Promise<void> {
    if (delta <= 0) {
      return
    }
    try {
      await distributedStore.incrementCounter(
        workspaceMacCacheKey(workspaceId),
        delta,
        calcEndOfDayTtl(),
      )
    } catch (error) {
      logger.warn(
        { err: error, workspaceId, delta },
        "[MacTrackingService] workspace MAC cache increment failed",
      )
    }
  }

  /**
   * Returns the per-workspace count of monthly presence rows actually
   * inserted this call (post dedup), keyed by `workspaceId`. Callers outside
   * this service (the worker's message listener) use this to mirror the
   * delta onto `WorkspaceUsage.macUsed` without re-deriving dedup/period
   * logic that lives here.
   */
  async track(events: MacInputEvent[]): Promise<Map<string, number>> {
    if (events.length === 0) {
      return new Map()
    }

    const deduped = await this.filterDuplicateSources(events)
    if (deduped.length === 0) {
      return new Map()
    }

    const workspaceIds = Array.from(new Set(deduped.map((e) => e.workspaceId)))
    const contextByWorkspace =
      await this.getQuotaContextByWorkspaceId(workspaceIds)

    const draftByKey = new Map<string, DraftEvent>()
    for (const event of deduped) {
      const context = contextByWorkspace.get(event.workspaceId)
      if (!context) {
        logger.debug(
          { workspaceId: event.workspaceId },
          "[MacTrackingService] no quota context, skipping event",
        )
        continue
      }

      const hourBucket = truncateHourInTimezone(
        event.occurredAt,
        DEFAULT_TIMEZONE,
      )

      const dedupKey = `${event.workspaceId}|${event.contactInboxId}|${event.eventType}|${hourBucket.getTime()}`
      const existingDraft = draftByKey.get(dedupKey)
      if (
        existingDraft &&
        existingDraft.occurredAt.getTime() >= event.occurredAt.getTime()
      ) {
        continue
      }

      draftByKey.set(dedupKey, {
        workspaceId: event.workspaceId,
        contactId: event.contactId,
        contactInboxId: event.contactInboxId as string,
        inboxId: event.inboxId as string,
        eventType: MAC_EVENT_TYPE_CODE[event.eventType],
        occurredAt: event.occurredAt,
        hourBucket,
        months: ledgerMonths(event.occurredAt, context.account, context.pool),
      })
    }

    const draftRows: DraftRow[] = Array.from(draftByKey.values()).flatMap(
      ({ months, ...draft }) =>
        ledgerWindows(months).map(({ start, end }) => ({
          ...draft,
          periodStart: start,
          periodEnd: end,
        })),
    )
    if (draftRows.length === 0) {
      return new Map()
    }

    const rows = await this.resolveMacIds(draftRows)
    if (rows.length === 0) {
      return new Map()
    }

    return await this.persistMonthlyRollup(rows, contextByWorkspace)
  }

  private async resolveMacIds(drafts: DraftRow[]): Promise<PreparedRow[]> {
    const workspaceMacIdByKey = await macRepository.ensureWorkspaceMac(
      drafts.map((draft) => ({
        workspaceId: draft.workspaceId,
        periodStart: draft.periodStart,
        periodEnd: draft.periodEnd,
      })),
    )

    const rows: PreparedRow[] = []
    for (const draft of drafts) {
      const key = workspaceMacKey(
        draft.workspaceId,
        draft.periodStart,
        draft.periodEnd,
      )
      const workspaceMacId = workspaceMacIdByKey.get(key)
      if (!workspaceMacId) {
        continue
      }
      rows.push({ ...draft, workspaceMacId })
    }
    return rows
  }

  private async getQuotaContextByWorkspaceId(
    workspaceIds: string[],
  ): Promise<Map<string, QuotaContext>> {
    const result = new Map<string, QuotaContext>()
    if (workspaceIds.length === 0) {
      return result
    }

    const cacheKeys = workspaceIds.map(quotaContextCacheKey)
    let cached: Record<string, QuotaContextCacheValue | null> = {}
    try {
      cached =
        (await distributedStore.getAll<QuotaContextCacheValue>(cacheKeys)) || {}
    } catch (error) {
      logger.error(
        { err: error },
        "[MacTrackingService] quota context cache get failed",
      )
      cached = {}
    }

    const missing: string[] = []
    for (const workspaceId of workspaceIds) {
      const cachedContext = cached[quotaContextCacheKey(workspaceId)]
      if (cachedContext) {
        result.set(workspaceId, {
          userId: cachedContext.userId,
          account: fromCachedAccount(cachedContext.account),
          pool: cachedContext.pool
            ? fromCachedAccount(cachedContext.pool)
            : null,
          ownerMetered: true,
        })
      } else {
        missing.push(workspaceId)
      }
    }

    if (missing.length === 0) {
      return result
    }

    const rows = await Promise.all(
      missing.map(async (workspaceId) => {
        const row = await db
          .select({
            workspaceId: workspaceMemberModel.workspaceId,
            userId: workspaceMemberModel.userId,
            periodStart: userQuotaModel.periodStart,
            periodEnd: userQuotaModel.periodEnd,
            usageStart: userQuotaModel.monthlyBotMessagesPeriodStart,
            createdAt: userModel.createdAt,
            poolOwnerId: tenantModel.ownerId,
            tenantStatus: tenantModel.status,
          })
          .from(workspaceMemberModel)
          .leftJoin(
            userQuotaModel,
            eq(userQuotaModel.userId, workspaceMemberModel.userId),
          )
          .innerJoin(userModel, eq(userModel.id, workspaceMemberModel.userId))
          .leftJoin(tenantModel, eq(tenantModel.id, userModel.tenantId))
          .where(
            and(
              eq(workspaceMemberModel.workspaceId, workspaceId),
              eq(workspaceMemberModel.role, "owner"),
            ),
          )
          .limit(1)
        return row ? row[0] : null
      }),
    )

    const cacheEntries: Array<{
      key: string
      value: unknown
      ttlInSeconds: number
    }> = []
    const enterprise = isEnterpriseEdition()
    for (const row of rows) {
      if (!row) {
        continue
      }
      if (!row.periodStart) {
        if (enterprise) {
          // Deliberately not cached: the period flips at the month boundary.
          const monthStart = utcMonthStart(new Date())
          result.set(row.workspaceId, {
            userId: row.userId,
            account: {
              periodStart: monthStart,
              periodEnd: null,
              createdAt: monthStart,
              usageStart: null,
            },
            pool: null,
            ownerMetered: false,
          })
        }
        continue
      }
      // A suspended tenant has no pool; the reseller's own rows are their pool.
      const isSubAccount =
        row.tenantStatus === "active" &&
        row.poolOwnerId !== null &&
        row.poolOwnerId !== row.userId
      const context: QuotaContext = {
        userId: row.userId,
        account: {
          periodStart: row.periodStart,
          periodEnd: row.periodEnd,
          createdAt: row.createdAt,
          usageStart: row.usageStart,
        },
        pool:
          isSubAccount && row.poolOwnerId
            ? await this.findUsageAccount(row.poolOwnerId)
            : null,
        ownerMetered: true,
      }
      result.set(row.workspaceId, context)
      cacheEntries.push({
        key: quotaContextCacheKey(row.workspaceId),
        value: {
          userId: context.userId,
          account: toCachedAccount(context.account),
          pool: context.pool ? toCachedAccount(context.pool) : null,
        } satisfies QuotaContextCacheValue,
        ttlInSeconds: calcBloomFilterTtl(new Date()),
      })
    }

    if (cacheEntries.length > 0) {
      try {
        await distributedStore.putMany(cacheEntries)
      } catch (error) {
        logger.error(
          { err: error },
          "[MacTrackingService] quota context cache set failed",
        )
      }
    }

    return result
  }

  private async findUsageAccount(userId: string): Promise<UsageAccount | null> {
    const [row] = await db
      .select({
        periodStart: userQuotaModel.periodStart,
        periodEnd: userQuotaModel.periodEnd,
        usageStart: userQuotaModel.monthlyBotMessagesPeriodStart,
        createdAt: userModel.createdAt,
      })
      .from(userModel)
      .leftJoin(userQuotaModel, eq(userQuotaModel.userId, userModel.id))
      .where(eq(userModel.id, userId))
      .limit(1)
    return row ?? null
  }

  private async filterDuplicateSources(
    events: MacInputEvent[],
  ): Promise<MacInputEvent[]> {
    const eventsWithContactInbox = events.filter((e) => e.contactInboxId)

    if (eventsWithContactInbox.length === 0) {
      return events
    }

    const now = new Date()
    const minuteKey = `mac:dedup:${formatMinuteBucket(now)}`
    const items = eventsWithContactInbox.map(
      (event) =>
        `${event.workspaceId}:${event.contactInboxId}:${event.eventType}`,
    )

    try {
      const results = await this.bloomFilterInstance.addMany(minuteKey, items, {
        errorRate: BLOOM_FILTER_ERROR_RATE,
        capacity: BLOOM_FILTER_CAPACITY,
        ttlSeconds: calcBloomFilterTtl(now),
      })

      return eventsWithContactInbox.filter((_, index) => results[index])
    } catch (error) {
      logger.error(
        { err: error },
        "[MacTrackingService] bloom filter dedup failed",
      )
      return events
    }
  }

  private async recordHourlyPresence(rows: HourlyPresenceRow[]): Promise<void> {
    if (rows.length === 0) {
      return
    }

    const draftByKey = new Map<string, HourlyPresenceRow>()
    for (const row of rows) {
      const key = `${row.workspaceId}|${row.hourBucket.toISOString()}|${row.contactInboxId}`
      draftByKey.set(key, row)
    }

    const dedupedRows = Array.from(draftByKey.values())
    const rowsByBloomKey = Map.groupBy(
      dedupedRows,
      (row) =>
        `mac:hourly-dedup:${row.workspaceId}:${row.hourBucket.toISOString()}`,
    )
    const now = new Date()
    const ttlSeconds =
      secondsUntilEndOfHour(now) + BLOOM_FILTER_HOUR_BUFFER_SECONDS
    const rowsToInsert: HourlyPresenceRow[] = []

    for (const [key, keyRows] of rowsByBloomKey) {
      const items = keyRows.map((row) => row.contactInboxId)
      const results = await this.bloomFilterInstance.addMany(key, items, {
        errorRate: BLOOM_FILTER_ERROR_RATE,
        capacity: HOURLY_BLOOM_FILTER_CAPACITY,
        ttlSeconds,
      })

      rowsToInsert.push(
        ...keyRows.filter((_, index) => results[index] === true),
      )
    }

    if (rowsToInsert.length === 0) {
      return
    }

    await macRepository.upsertHourlyPresence(rowsToInsert)
  }

  private async persistMonthlyRollup(
    rows: PreparedRow[],
    contextByWorkspace: Map<string, QuotaContext>,
  ): Promise<Map<string, number>> {
    // Pool rows are left out: the returned totals and live counters count the
    // owner's rows, and the pool's counter is raised by the quota sync.
    const workspaceIdByMacId = new Map<string, string>()
    for (const row of rows.filter(isOwnerRow)) {
      workspaceIdByMacId.set(row.workspaceMacId, row.workspaceId)
    }

    try {
      const deltas = await db.transaction(async (tx) => {
        const workspaceDeltas = await macRepository.upsertMonthlyPresence(
          rows,
          tx,
        )
        if (workspaceDeltas.length === 0) {
          return [] as WorkspaceMacDelta[]
        }

        const workspaceCountDeltas: CountDelta[] = workspaceDeltas.map(
          (delta) => ({ id: delta.workspaceMacId, count: delta.count }),
        )

        await macRepository.addWorkspaceMacCount(workspaceCountDeltas, tx)
        return workspaceDeltas
      })

      await this.incrementCaches(
        deltas.filter((delta) => workspaceIdByMacId.has(delta.workspaceMacId)),
        workspaceIdByMacId,
        contextByWorkspace,
      )

      const workspaceTotals = new Map<string, number>()
      for (const delta of deltas) {
        const workspaceId = workspaceIdByMacId.get(delta.workspaceMacId)
        if (!workspaceId || delta.count === 0) {
          continue
        }
        workspaceTotals.set(
          workspaceId,
          (workspaceTotals.get(workspaceId) ?? 0) + delta.count,
        )
      }
      return workspaceTotals
    } catch (error) {
      logger.error({ err: error }, "[MacTrackingService] monthly path failed")
      return new Map()
    }
  }

  private async incrementCaches(
    deltas: WorkspaceMacDelta[],
    workspaceIdByMacId: Map<string, string>,
    contextByWorkspace: Map<string, QuotaContext>,
  ): Promise<void> {
    if (deltas.length === 0) {
      return
    }

    const workspaceTotals = new Map<string, number>()
    const userTotals = new Map<string, number>()
    let deploymentTotal = 0
    for (const delta of deltas) {
      const workspaceId = workspaceIdByMacId.get(delta.workspaceMacId)
      if (!workspaceId) {
        continue
      }
      workspaceTotals.set(
        workspaceId,
        (workspaceTotals.get(workspaceId) ?? 0) + delta.count,
      )
      const context = contextByWorkspace.get(workspaceId)
      if (context) {
        deploymentTotal += delta.count
      }
      if (context?.ownerMetered) {
        userTotals.set(
          context.userId,
          (userTotals.get(context.userId) ?? 0) + delta.count,
        )
      }
    }

    const ttl = calcEndOfDayTtl()
    const ops: Promise<unknown>[] = []
    if (isEnterpriseEdition() && deploymentTotal > 0) {
      ops.push(this.incrementDeploymentQuotaMac(deploymentTotal))
    }
    for (const [workspaceId, delta] of workspaceTotals) {
      if (delta === 0) {
        continue
      }
      ops.push(
        distributedStore.incrementCounter(
          workspaceMacCacheKey(workspaceId),
          delta,
          ttl,
        ),
      )
    }

    for (const [userId, delta] of userTotals) {
      if (delta === 0) {
        continue
      }
      ops.push(this.incrementUserQuotaMac(userId, delta))
    }

    try {
      await Promise.all(ops)
    } catch (error) {
      logger.error(
        { err: error },
        "[MacTrackingService] INCRBY cache update failed",
      )
    }
  }
  private incrementUserQuotaMac(userId: string, count: number): Promise<void> {
    return this.incrementLiveMac({
      key: liveKeyFor(USER_QUOTA_LABEL, userId),
      count,
      seed: async () =>
        (
          await db.query.userQuotaModel.findFirst({
            where: { userId },
            columns: { macUsed: true },
          })
        )?.macUsed ?? 0,
      logContext: { userId },
    })
  }

  /**
   * Enterprise: the deployment-wide MAC live counter (Redis only between
   * syncs), cold-seeded from `DeploymentQuota.macUsed`.
   */
  private incrementDeploymentQuotaMac(count: number): Promise<void> {
    const periodStart = utcMonthStart(new Date())
    return this.incrementLiveMac({
      key: liveKeyFor(DEPLOYMENT_QUOTA_LABEL, DEPLOYMENT_QUOTA_ID),
      count,
      // A row still on last month holds last month's MAC: this month starts at 0.
      seed: async () => {
        const row = await deploymentQuotaRepository.find()
        return row?.periodStart?.getTime() === periodStart.getTime()
          ? row.macUsed
          : 0
      },
      periodIso: periodStart.toISOString(),
      logContext: { scope: "deployment" },
    })
  }

  private async incrementLiveMac(input: {
    key: string
    count: number
    seed: () => Promise<number>
    /** Deployment only: the UTC month the period counters must belong to. */
    periodIso?: string
    logContext: Record<string, string>
  }): Promise<void> {
    const { key, count } = input
    if (count <= 0) {
      return
    }
    try {
      const client = await cacheConnections.useExisting()
      // One round trip: rolls a deployment hash to this month first.
      const increment = async () => {
        const [code] = (await client.eval(
          LIVE_COUNTER_APPLY_LUA,
          1,
          key,
          input.periodIso ?? "",
          MAC_LIVE_FIELD,
          LIVE_COUNTER_OPS.increment,
          String(count),
        )) as [code: number, value: number]
        return code !== LIVE_COUNTER_APPLY_CODES.missing
      }
      if (await increment()) {
        return
      }
      // Cold seed with `hsetnx` so a concurrent seed can never clobber a
      // concurrent increment: whichever writes the field first wins. A
      // deployment seed also seeds the month marker, so a Redis flush cannot
      // carry the counter into the next month.
      await client.hsetnx(key, MAC_LIVE_FIELD, String(await input.seed()))
      if (input.periodIso) {
        await client.hsetnx(key, DEPLOYMENT_QUOTA_PERIOD_FIELD, input.periodIso)
      }
      if (!(await increment())) {
        logger.warn(
          { ...input.logContext, count },
          "[MacTrackingService] quota mac increment still missing after seeding",
        )
      }
    } catch (err) {
      logger.warn(
        { err, ...input.logContext, count },
        "[MacTrackingService] quota mac increment failed",
      )
    }
  }
}

export const macTrackingService = new MacTrackingService()
