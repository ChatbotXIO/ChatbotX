import { macRepository } from "@chatbotx.io/analytics"
import {
  eventUsageMonth,
  toUsageAccount,
} from "@chatbotx.io/analytics/mac-period"
import {
  and,
  type DatabaseClient,
  db,
  describeDatabaseError,
  eq,
  inArray,
  isNull,
  sql,
} from "@chatbotx.io/database/client"
import {
  type WorkspaceMemberPermissions,
  workspaceMemberRoles,
} from "@chatbotx.io/database/partials"
import {
  conversionStatRepository,
  templateStoreRepository,
  templateUninstallStateRepository,
} from "@chatbotx.io/database/repositories"
import {
  type WorkspaceDeletionRequestState,
  workspaceRepository,
} from "@chatbotx.io/database/repositories/workspace"
import {
  ROOT_TENANT_ID,
  workspaceMemberModel,
  workspaceModel,
} from "@chatbotx.io/database/schema"
import type { WorkspaceModel } from "@chatbotx.io/database/types"
import { distributedLock, withCache } from "@chatbotx.io/redis"
import { formatInTimeZone } from "date-fns-tz"
import { adsLeadExportService } from "../ads-lead/export"
import { AiPlatformError } from "../ai-platform/types"
import {
  dispatchAuditRecord,
  dispatchAuditRecordSafely,
} from "../audit/dispatcher"
import { BaseService } from "../base.service"
import { connectionStateService } from "../connection/state-service"
import { contactActivityService } from "../contact-activity/service"
import { contactInboxPostService } from "../contact-inbox-post/service"
import { markRawHistoryDaysDirty } from "../conversions/local-days"
import { tenantService } from "../enterprise/tenant/service"
import {
  limitReachedFor,
  notFoundException,
  WorkspacePurgeIncompleteError,
  workspaceDeletionStartedException,
  workspaceLimitReachedException,
} from "../errors"
import { exportFileService } from "../export-file/service"
import { isCommunity } from "../keys"
import { logger } from "../logger"
import { notifyWorkspaceCurrencyChange } from "../pipeline/currency-refresh"
import { quotaEnforcementService } from "../quota-enforcement/service"
import { resourceDeletionLogService } from "../resource-deletion-log/service"
import { templateInstallIntentService } from "../template/install-intent"
import { dispatchStagedInstalls } from "../template/installation-dispatch"
import {
  stageSharedTemplateInstall,
  stageTenantDefaultInstall,
} from "../template/installation-stage"
import { bumpTemplateStoreVersion } from "../template/store-cache"
import { temporaryFileService } from "../temporary-file/service"
import { userQuotaService } from "../user-quota/service"
import { workspaceDeletionRecordService } from "../workspace-deletion-record/service"
import { withPurgeTimeouts } from "../workspace-lifecycle/purge-batch"
import {
  type WorkspaceTeardownIntegrations,
  workspaceLifecycleService,
} from "../workspace-lifecycle/service"
import { FULL_WORKSPACE_MEMBER_PERMISSIONS } from "../workspace-member/permissions"
import {
  WORKSPACE_ROW_CACHE_VERSION,
  workspaceMemberCacheTag,
  workspaceMemberService,
  workspaceRosterCacheTag,
} from "../workspace-member/service"
import {
  closePreviousWorkspaceDeletionRequest,
  completeWorkspaceDeletionLog,
  workspaceDeletionTarget,
} from "./deletion-log"
import { nextScheduledDeletionAt } from "./deletion-schedule"
import {
  compensateWorkspaceQuotaConsumption,
  releaseWorkspaceSeat,
  type WorkspaceQuotaConsumption,
} from "./quota-consumption"

type WorkspaceWhere = Partial<{ id: string; ownerId: string }>
type EnsureOwnerWorkspaceInput = {
  ownerId: string
  name: string
  tx?: DatabaseClient
  quotaConsumption?: WorkspaceQuotaConsumption
  /** Tenant of the host the request came in on (server-resolved, never client input). */
  hostTenantId?: string
}

/** What `writeWorkspace` has already done, for `insertWorkspace`'s rollback. */
type WriteProgress = {
  workspaceId?: string
  /** A white-label default staged a `pending` install in this transaction: dispatch it once the transaction commits. */
  hasStagedInstall?: boolean
  teamMemberUsage: { liveIncrementedCount: number }
}
type DueWorkspace = Pick<WorkspaceModel, "id" | "ownerId" | "tenantId">

const stableKey = (where: WorkspaceWhere) =>
  JSON.stringify(Object.fromEntries(Object.entries(where).sort()))

const PURGE_WORKSPACE_TEARDOWN_CONCURRENCY = 5
const PURGE_WORKSPACE_MAX_DURATION_MS = 45 * 60 * 1000
const COMMUNITY_MAX_WORKSPACES = 1
const WORKSPACE_LIMIT_LOCK_TIMEOUT_SECONDS = 30

// Every new membership (owner and additional members alike) starts with the
// same defaults — mirrors `acceptInvitationAction`'s member insert.
const DEFAULT_MEMBER_NOTIFICATION_TYPES = {
  notifyAdmin: true,
  newMessageToHuman: true,
  newOrder: true,
  postFailed: true,
  postNeedsReview: true,
  publishConnection: true,
}
const DEFAULT_MEMBER_NOTIFICATION_CHANNELS = {
  messenger: true,
  email: true,
  telegram: true,
  browser: true,
}

const WORKSPACE_SETTINGS_KEYS = [
  "defaultReply",
  "defaultReplyFrequency",
  "smartResponseDelaySeconds",
  "capiLimitedDataUse",
  "orderEventDedup",
  "logo",
  "targetCountry",
  "language",
  "timezone",
  "timeDisplayFormat",
  "brandColor",
  "developmentMode",
] as const

class WorkspaceService extends BaseService {
  async findOrFail(props: {
    where: WorkspaceWhere
    tx?: DatabaseClient
  }): Promise<WorkspaceModel> {
    const workspace = await this.find(props)
    if (!workspace) {
      throw notFoundException("Workspace not found")
    }
    return workspace
  }

  async findById(props: {
    fresh?: boolean
    id: string
    tx?: DatabaseClient
  }): Promise<WorkspaceModel> {
    if (props.fresh) {
      const workspace = await (props.tx ?? db).query.workspaceModel.findFirst({
        where: { id: props.id },
      })
      if (!workspace) {
        throw notFoundException("Workspace not found")
      }
      return workspace
    }
    return await this.findOrFail({ where: { id: props.id }, tx: props.tx })
  }

  async find(props: {
    where: WorkspaceWhere
    tx?: DatabaseClient
  }): Promise<WorkspaceModel | undefined> {
    const { where, tx = db } = props

    return await withCache(
      `workspaces:${WORKSPACE_ROW_CACHE_VERSION}:${stableKey(props.where)}`,
      async () =>
        await tx.query.workspaceModel.findFirst({
          where,
        }),
      {
        dynamicTags: (result) =>
          result ? [`workspaces:${result.id}`] : undefined,
      },
    )
  }

  /**
   * Workspaces `ownerId` owns (never merely belongs to), keyset-paged by id.
   * `tenantId` restricts to one tenant so a white-label host lists only its own.
   */
  async listOwnedByUser(props: {
    ownerId: string
    tenantId?: string
    after?: string
    limit?: number
  }): Promise<{ data: WorkspaceModel[]; nextCursor: string | null }> {
    const limit = Math.min(props.limit ?? 50, 100)
    const rows = await workspaceRepository.listOwnedPage({
      ownerId: props.ownerId,
      tenantId: props.tenantId,
      after: props.after,
      limit: limit + 1,
    })
    const data = rows.slice(0, limit)
    return {
      data,
      nextCursor: rows.length > limit ? (data.at(-1)?.id ?? null) : null,
    }
  }

  async findActiveByOwner(props: {
    ownerId: string
    tx?: DatabaseClient
  }): Promise<WorkspaceModel | undefined> {
    return await workspaceRepository.findActiveByOwner(
      { ownerId: props.ownerId },
      props.tx,
    )
  }

  /**
   * Finds or creates an owner-scoped workspace under a transaction-scoped
   * advisory lock. The lookup defines each caller's reuse policy; `create`
   * retains the caller's transaction and quota semantics.
   */
  private async ensureForOwner(
    props: EnsureOwnerWorkspaceInput,
    findExisting: (
      input: { ownerId: string; tenantId: string },
      tx: DatabaseClient,
    ) => Promise<WorkspaceModel | undefined>,
  ): Promise<WorkspaceModel> {
    const { ownerId, name, tx, quotaConsumption, hostTenantId } = props
    const run = async (lockTx: DatabaseClient): Promise<WorkspaceModel> => {
      await workspaceRepository.lockFirstWorkspace({ ownerId }, lockTx)
      // Reuse only a workspace of the tenant this request targets: a reseller
      // owner on their white-label host must not get a root workspace back
      // (and the other way round).
      const tenantId = await this.resolveWorkspaceTenant({
        ownerId,
        hostTenantId,
      })
      const existing = await findExisting({ ownerId, tenantId }, lockTx)
      if (existing) {
        // Nothing new to install into: a share page's choice must not carry
        // over to whatever this user creates next.
        await templateInstallIntentService.clear(ownerId)
        return existing
      }
      return await this.create({
        data: { name, ownerId, tenantId },
        createdBy: ownerId,
        tx: lockTx,
        quotaConsumption,
        hostTenantId,
      })
    }

    return tx ? await run(tx) : await db.transaction(run)
  }

  /**
   * The owner's live workspace, created when they have none. Serialized per
   * owner with a transaction-scoped advisory lock so two tabs opening `/` at
   * once cannot both create one. A Redis lock would not fence a caller-owned
   * `tx` (its writes are invisible to the other caller until commit), so the
   * lock rides the transaction that stays open until `create` commits.
   */
  async ensureFirstForOwner(
    props: EnsureOwnerWorkspaceInput,
  ): Promise<WorkspaceModel> {
    return await this.ensureForOwner(props, (input, tx) =>
      workspaceRepository.findActiveByOwner(input, tx),
    )
  }

  /**
   * The owner's empty live workspace, created when none remain. Channel
   * connects reuse an unfinished target on replay but never attach a channel
   * to a workspace that already has an Inbox.
   */
  async ensureConnectTargetForOwner(
    props: EnsureOwnerWorkspaceInput,
  ): Promise<WorkspaceModel> {
    return await this.ensureForOwner(props, (input, tx) =>
      workspaceRepository.findEmptyActiveByOwner(input, tx),
    )
  }

  // Auth gate — membership must take effect immediately on removal, so this
  // intentionally skips withCache (unlike find() above), matching
  // WorkspaceMemberService.findMembership. Used to fetch the workspace for a
  // platform-support caller with no real WorkspaceMember row, so a revoke
  // (disable()) ends the session on the very next request even if cache
  // invalidation failed.
  async findForAuth(props: {
    id: string
    tx?: DatabaseClient
  }): Promise<WorkspaceModel | undefined> {
    const { id, tx = db } = props
    return await tx.query.workspaceModel.findFirst({ where: { id } })
  }

  isActiveNow(workspace: {
    isActive: boolean
    startTime: string | null
    endTime: string | null
    timezone: string
  }): boolean {
    if (!workspace.isActive) {
      return false
    }
    if (!(workspace.startTime && workspace.endTime)) {
      return true
    }
    const { startTime, endTime } = workspace
    const currentTime = formatInTimeZone(
      new Date(),
      workspace.timezone,
      "HH:mm",
    )

    if (startTime <= endTime) {
      return currentTime >= startTime && currentTime <= endTime
    }
    // Overnight window (endTime is earlier than startTime, e.g. 22:00-06:00).
    return currentTime >= startTime || currentTime <= endTime
  }

  /**
   * Writes only the workspace's API-editable settings. A strict allow-list on
   * purpose: the public API must never be able to touch status, plan, owner or
   * tenant through this path, whatever object a caller hands in.
   */
  async updateSettings(props: {
    id: string
    data: Partial<
      Pick<
        typeof workspaceModel.$inferInsert,
        | "defaultReply"
        | "defaultReplyFrequency"
        | "smartResponseDelaySeconds"
        | "capiLimitedDataUse"
        | "orderEventDedup"
        | "logo"
        | "targetCountry"
        | "language"
        | "timezone"
        | "timeDisplayFormat"
        | "brandColor"
        | "developmentMode"
      >
    >
  }): Promise<WorkspaceModel> {
    // `defaultReply` holds the id of the Flow the Default Reply runs: it must be
    // one of this workspace's flows, or every later default reply fails.
    if (typeof props.data.defaultReply === "string") {
      const flow = await db.query.flowModel.findFirst({
        where: { id: props.data.defaultReply, workspaceId: props.id },
        columns: { id: true },
      })
      if (!flow) {
        throw notFoundException("Flow not found")
      }
    }
    const picked = Object.fromEntries(
      WORKSPACE_SETTINGS_KEYS.flatMap((key) =>
        props.data[key] === undefined ? [] : [[key, props.data[key]]],
      ),
    )
    // Nothing to write (an empty PATCH): an UPDATE with no SET is an error.
    if (Object.keys(picked).length === 0) {
      return await this.findById({ id: props.id })
    }
    const updated = await this.update({ id: props.id, data: picked })
    if (props.data.targetCountry !== undefined) {
      // Pipelines follow the country's currency unless they set their own.
      // Notified on every write of the country, not only on a change: comparing
      // with a value read before the write races with a concurrent save (the
      // later one would see no change and skip), and a refetch is cheap.
      await notifyWorkspaceCurrencyChange(props.id)
    }
    return updated
  }

  async update(props: {
    id: string
    data: Partial<typeof workspaceModel.$inferInsert>
    tx?: DatabaseClient
  }): Promise<WorkspaceModel> {
    const { id, data, tx = db } = props

    // Fetched before the write so the audit message can tell a real rename
    // apart from a no-op save that resubmits the same name (e.g. the Basic
    // settings form always sends `name`, changed or not).
    let previousName: string | undefined
    if (data.name !== undefined) {
      previousName = (
        await tx.query.workspaceModel.findFirst({
          where: { id },
          columns: { name: true },
        })
      )?.name
    }

    const updateWhere =
      data.scheduledDeletionAt === undefined
        ? eq(workspaceModel.id, id)
        : and(eq(workspaceModel.id, id), isNull(workspaceModel.purgeStartedAt))
    // The write and the stat re-marking are one transaction: a zone that changed
    // always leaves its days marked (the caller's own transaction when it has one).
    const write = async (client: DatabaseClient) => {
      if (
        data.aiPlatformAutoReply === true &&
        data.aiPlatformEnabled !== true
      ) {
        const [current] = await client
          .select({ enabled: workspaceModel.aiPlatformEnabled })
          .from(workspaceModel)
          .where(eq(workspaceModel.id, id))
          .for("no key update")
        if (!current?.enabled || data.aiPlatformEnabled === false) {
          throw new AiPlatformError("notConfigured")
        }
      }
      if (data.timezone !== undefined) {
        // Waits for every terminal write and backfill batch that resolved the old zone
        // and blocks new ones until this commits, so each of them marks its day by one
        // zone or the other, never by an old zone after the days were marked.
        await conversionStatRepository.lockTimezoneExclusive(id, client)
      }
      // A change of the time zone moves events between local days. The previous zone is
      // read FOR UPDATE inside this transaction, so two concurrent changes (A to B and
      // B to A) take turns and each compares with the zone the other left.
      const [previous] =
        data.timezone === undefined
          ? []
          : await client
              .select({ timezone: workspaceModel.timezone })
              .from(workspaceModel)
              .where(eq(workspaceModel.id, id))
              .for("update")
      const [row] = await client
        .update(workspaceModel)
        .set(data)
        .where(updateWhere)
        .returning()
      if (!row) {
        throw workspaceDeletionStartedException()
      }
      if (previous && data.timezone !== previous.timezone) {
        await markRawHistoryDaysDirty({ workspaceId: id }, client)
      }
      return row
    }
    const updated = props.tx ? await write(tx) : await db.transaction(write)

    await this.invalidateWorkspaceCache(id, tx)

    // Only when a caller-owned transaction hasn't been passed in — emitting
    // here while nested in an open db.transaction(...) would enqueue an audit
    // row for a write that might still roll back.
    const changedKeys = Object.keys(data)
    const deletionMetadataKeys = new Set([
      "deletionRequestedAt",
      "deletionRequestedById",
      "scheduledDeletionAt",
    ])
    const onlyDeletionMetadataChanged =
      changedKeys.length > 0 &&
      changedKeys.every((key) => deletionMetadataKeys.has(key))
    if (!props.tx && changedKeys.length > 0 && !onlyDeletionMetadataChanged) {
      const nameChanged = data.name !== undefined && data.name !== previousName
      await this.audit(
        "update",
        nameChanged
          ? "changed the workspace name"
          : "updated the workspace configuration",
      )
    }

    return updated
  }

  private async invalidateWorkspaceCache(
    id: string,
    tx: DatabaseClient,
  ): Promise<void> {
    const memberUserIds = await workspaceMemberService.listUserIdsByWorkspaceId(
      { tx, workspaceId: id },
    )
    await this.invalidateCacheTags([
      `workspaces:${id}`,
      ...memberUserIds.map((userId) => workspaceMemberCacheTag(userId)),
    ])
  }

  /** The stored logo path: `null` when unset, `undefined` when there is no such workspace. */
  async findLogo(props: {
    id: string
    tx?: DatabaseClient
  }): Promise<string | null | undefined> {
    const { id, tx = db } = props
    const workspace = await tx.query.workspaceModel.findFirst({
      where: { id },
      columns: { logo: true },
    })
    return workspace?.logo
  }

  /**
   * Stores `logo` only while the workspace still has none, so a logo picked in
   * the meantime is never overwritten. Returns whether the row was written.
   */
  async setLogoIfEmpty(props: {
    id: string
    logo: string
    tx?: DatabaseClient
  }): Promise<boolean> {
    const { id, logo, tx = db } = props

    const updated = await tx
      .update(workspaceModel)
      .set({ logo })
      .where(and(eq(workspaceModel.id, id), isNull(workspaceModel.logo)))
      .returning({ id: workspaceModel.id })

    if (updated.length === 0) {
      return false
    }

    const memberUserIds = await workspaceMemberService.listUserIdsByWorkspaceId(
      { tx, workspaceId: id },
    )
    await this.invalidateCacheTags([
      `workspaces:${id}`,
      ...memberUserIds.map((userId) => workspaceMemberCacheTag(userId)),
    ])

    // Same rule as `update`: never audit a write a caller-owned transaction
    // might still roll back.
    if (!props.tx) {
      await dispatchAuditRecord({
        workspaceId: id,
        action: "update",
        detail: "changed the workspace logo",
      })
    }

    return true
  }

  async scheduleDeletion(props: {
    actorId: string
    id: string
    tx?: DatabaseClient
  }): Promise<WorkspaceModel> {
    const workspace = await this.changeDeletionRequest({
      id: props.id,
      tx: props.tx,
      change: async (tx, current) => {
        const updated = await this.update({
          id: props.id,
          tx,
          data: {
            deletionRequestedAt: new Date(),
            deletionRequestedById: props.actorId,
            scheduledDeletionAt: nextScheduledDeletionAt(),
          },
        })
        // A repeat submit replaces the earlier request (and its deadline), so
        // each accepted submit stays its own row with its own requester.
        if (current?.scheduledDeletionAt) {
          await closePreviousWorkspaceDeletionRequest(current, tx)
        }
        await resourceDeletionLogService.recordRequest({
          resource: workspaceDeletionTarget(updated.id, updated.name),
          status: "pending",
          requestedByUserId: props.actorId,
          tx,
        })
        return updated
      },
    })
    if (!props.tx) {
      await this.writeScheduledDeletionAudit({
        actorId: props.actorId,
        id: props.id,
      })
    }
    return workspace
  }

  async finalizeScheduledDeletion(props: {
    actorId: string
    id: string
  }): Promise<void> {
    // The audit goes first and never throws: a failed invalidation must not
    // lose the record of a deletion that is already committed.
    await this.writeScheduledDeletionAudit(props)
    await this.invalidateWorkspaceCache(props.id, db)
  }

  private async writeScheduledDeletionAudit(props: {
    actorId: string
    id: string
  }): Promise<void> {
    await dispatchAuditRecordSafely(
      {
        action: "schedule_deletion",
        detail: "scheduled the workspace for deletion",
        userId: props.actorId,
        workspaceId: props.id,
      },
      "workspace-deletion: failed to dispatch schedule audit record",
    )
  }

  async cancelDeletion(props: {
    id: string
    tx?: DatabaseClient
  }): Promise<WorkspaceModel> {
    const workspace = await this.changeDeletionRequest({
      id: props.id,
      tx: props.tx,
      change: async (tx, current) => {
        const updated = await this.update({
          id: props.id,
          tx,
          data: {
            deletionRequestedAt: null,
            deletionRequestedById: null,
            scheduledDeletionAt: null,
          },
        })
        // Nothing to close, and no table scan to pay for, on a workspace that
        // was never scheduled (or whose request an earlier cancel already closed).
        if (current?.scheduledDeletionAt) {
          await closePreviousWorkspaceDeletionRequest(current, tx)
        }
        return updated
      },
    })
    if (!props.tx) {
      await this.writeCancelledDeletionAudit({ id: props.id })
    }
    return workspace
  }

  async finalizeCancelledDeletion(props: {
    actorId: string
    id: string
  }): Promise<void> {
    await this.writeCancelledDeletionAudit(props)
    await this.invalidateWorkspaceCache(props.id, db)
  }

  private async writeCancelledDeletionAudit(props: {
    /** Left out, the audit row takes the actor of the audit context. */
    actorId?: string
    id: string
  }): Promise<void> {
    await dispatchAuditRecordSafely(
      {
        action: "cancel_deletion",
        detail: "canceled the workspace deletion",
        userId: props.actorId,
        workspaceId: props.id,
      },
      "workspace-deletion: failed to dispatch cancel audit record",
    )
  }

  /**
   * Changes a workspace's deletion request and writes its log row in one
   * transaction (the caller's when `tx` is passed), under a lock on the
   * workspace row so concurrent schedule/cancel calls serialize. `change`
   * receives the row as it was before the change. When this call opened the
   * transaction the caches are invalidated again after the commit, because
   * `update` invalidates them before it.
   */
  private async changeDeletionRequest(props: {
    id: string
    tx?: DatabaseClient
    change: (
      tx: DatabaseClient,
      current: WorkspaceDeletionRequestState | undefined,
    ) => Promise<WorkspaceModel>
  }): Promise<WorkspaceModel> {
    const run = async (tx: DatabaseClient): Promise<WorkspaceModel> => {
      const current = await workspaceRepository.findByIdForUpdate(
        { id: props.id },
        tx,
      )
      return await props.change(tx, current)
    }
    if (props.tx) {
      return await run(props.tx)
    }
    const workspace = await db.transaction(run)
    await this.invalidateWorkspaceCache(props.id, db)
    return workspace
  }

  /**
   * Purge workspaces whose scheduled deletion grace period has elapsed.
   *
   * Scheduled callers MUST wrap this method in the repository's distributed
   * lock (`distributedLockFactory(...).runExclusive` or
   * `scheduler.withLock`). The worker queue does not provide singleton
   * execution across concurrent workers or replicas; the split claim/teardown
   * transactions make the method idempotent, but do not prevent duplicate
   * work without a caller-owned lock.
   */
  async purgeDueScheduled(props?: {
    chunkSize?: number
    maxChunks?: number
    integrations?: WorkspaceTeardownIntegrations
    /**
     * Lets go of a purged workspace's payment providers (the store's Stripe
     * account, its PayPal webhook) before their rows go with the cascade.
     * Passed in by the worker, so this module never loads the payments graph.
     */
    teardownPaymentProviders?: (workspaceId: string) => Promise<void>
  }): Promise<number> {
    const chunkSize = props?.chunkSize ?? 500
    const maxChunks = props?.maxChunks ?? 20
    const deadlineAt = Date.now() + PURGE_WORKSPACE_MAX_DURATION_MS
    let totalDeleted = 0
    const reconciles = new Map<string, { ownerId: string; tenantId: string }>()

    for (let chunk = 0; chunk < maxChunks; chunk++) {
      if (Date.now() >= deadlineAt) {
        logger.info(
          { durationMs: PURGE_WORKSPACE_MAX_DURATION_MS },
          "workspace-purge: deadline reached, deferring remaining work",
        )
        break
      }

      // Claim a chunk of due workspaces in a short transaction and immediately
      // release the FOR UPDATE locks. The heavy per-workspace teardown runs
      // outside any transaction so million-row deletes never hold a workspace
      // row lock; the final workspace-row delete runs in its own short
      // transaction below.
      const claimed = await db.transaction(async (tx) => {
        const due = await tx.execute<
          Pick<WorkspaceModel, "id" | "ownerId" | "tenantId">
        >(sql`
          SELECT "id", "ownerId", "tenantId"
          FROM "Workspace"
          WHERE "purgeStartedAt" IS NOT NULL
             OR (
               "scheduledDeletionAt" IS NOT NULL
               AND "scheduledDeletionAt" < NOW()
             )
          ORDER BY COALESCE("purgeStartedAt", "scheduledDeletionAt") ASC, "id" ASC
          LIMIT ${chunkSize}
          FOR UPDATE SKIP LOCKED
        `)

        if (due.rows.length === 0) {
          return { rows: [] as typeof due.rows, memberUserIds: [] as string[] }
        }

        const memberUserIds = await tx
          .select({ userId: workspaceMemberModel.userId })
          .from(workspaceMemberModel)
          .where(
            inArray(
              workspaceMemberModel.workspaceId,
              due.rows.map((row) => row.id),
            ),
          )

        return {
          rows: due.rows,
          memberUserIds: memberUserIds.map((row) => row.userId),
        }
      })

      if (claimed.rows.length === 0) {
        break
      }

      // Per-workspace guard: a teardown failure on one workspace must not abort
      // the whole cron (BullMQ would retry the entire batch forever). Only
      // workspaces that tear down cleanly are deleted below; a failed one keeps
      // its `scheduledDeletionAt` and is retried on the next tick.
      const teardownResults = await mapWithConcurrency(
        claimed.rows,
        PURGE_WORKSPACE_TEARDOWN_CONCURRENCY,
        async (workspace) =>
          await this.teardownDueWorkspace(
            workspace,
            props?.integrations,
            deadlineAt,
            props?.teardownPaymentProviders,
          ),
      )
      const deleted = teardownResults.filter(isNonNull)

      // A full chunk that tore down nothing is a systemic failure (e.g. the DB
      // is unhealthy): stop instead of spinning through maxChunks re-claiming
      // the same rows. The next scheduled tick retries.
      if (deleted.length === 0) {
        break
      }

      totalDeleted += deleted.length
      for (const workspace of deleted) {
        reconciles.set(`${workspace.ownerId}:${workspace.tenantId}`, {
          ownerId: workspace.ownerId,
          tenantId: workspace.tenantId,
        })
      }

      const cacheTags = [
        ...deleted.map((workspace) => `workspaces:${workspace.id}`),
        ...claimed.memberUserIds.map(workspaceMemberCacheTag),
      ]
      await this.invalidateCacheTags(cacheTags)

      logger.info(
        { deleted: deleted.length },
        "workspace-purge: workspaces purged",
      )

      // Stop when this chunk claimed fewer than a full batch — no more due
      // workspaces remain. Keyed off *claimed* (not *succeeded*) so a single
      // failing workspace can't cut the run short while others are still due;
      // failed ones are re-attempted on later chunks (bounded by maxChunks) and
      // on the next tick.
      if (claimed.rows.length < chunkSize) {
        break
      }
    }

    await Promise.allSettled(
      [...reconciles.values()].map(async ({ ownerId, tenantId }) => {
        try {
          await userQuotaService.reconcileOwnerAfterTeardown(ownerId, tenantId)
        } catch (err) {
          logger.error(
            { err, ownerId, tenantId },
            "workspace-purge: failed to reconcile owner quota",
          )
        }
      }),
    )

    return totalDeleted
  }

  private async writeDeletionRecord(workspace: DueWorkspace): Promise<void> {
    const record = await workspaceDeletionRecordService.recordForWorkspace({
      workspace,
    })
    if (record?.created) {
      logger.info(
        {
          ownerId: workspace.ownerId,
          usageSnapshot: record.usageSnapshot,
          workspaceId: workspace.id,
        },
        "workspace-purge: deletion record written",
      )
    }
  }

  private async teardownDueWorkspace(
    workspace: DueWorkspace,
    integrations: WorkspaceTeardownIntegrations | undefined,
    deadlineAt: number,
    teardownPaymentProviders?: (workspaceId: string) => Promise<void>,
  ): Promise<DueWorkspace | null> {
    try {
      if (Date.now() >= deadlineAt) {
        throw new WorkspacePurgeIncompleteError(workspace.id, "deadline")
      }

      const fencedWorkspace = await this.acquirePurgeFence(workspace.id)
      if (!fencedWorkspace) {
        return null
      }
      await this.writeDeletionRecord(fencedWorkspace)

      await workspaceLifecycleService.freezeWorkspaceRuntime(
        fencedWorkspace.id,
        deadlineAt,
      )

      await workspaceLifecycleService
        .disconnectWorkspaceIntegrations(fencedWorkspace.id)
        .catch((err) => {
          logger.error(
            { err, workspaceId: fencedWorkspace.id },
            "workspace-purge: failed to disconnect workspace integrations",
          )
        })
      // The store's Stripe account and PayPal webhook, before their rows go
      // with the workspace's cascade.
      await teardownPaymentProviders?.(fencedWorkspace.id).catch((err) => {
        logger.error(
          { err, workspaceId: fencedWorkspace.id },
          "workspace-purge: failed to disconnect payment providers",
        )
      })

      const { pendingReleases } =
        await workspaceLifecycleService.disconnectWorkspaceChannels({
          integrations,
          teardownLevel: "disconnect",
          reason: "workspace_purge",
          workspaceId: fencedWorkspace.id,
          ownerId: fencedWorkspace.ownerId,
        })
      // No enclosing transaction owns this call — nothing to wait on, so
      // release each deferred `channels` quota unit right away (same timing
      // `transition` used before the `pendingRelease` handshake existed).
      for (const pendingRelease of pendingReleases) {
        await connectionStateService.releasePendingQuota(pendingRelease)
      }

      // Lead export files hold stored objects (with lead answers) and their keys are only on
      // the export rows: the objects go first, before the heavy-data drain deletes the rows.
      const leadExportPurge = await adsLeadExportService.purgeWorkspace({
        deadlineAt,
        workspaceId: fencedWorkspace.id,
      })
      if (!leadExportPurge.complete) {
        throw new WorkspacePurgeIncompleteError(
          fencedWorkspace.id,
          "AdsLeadExport",
        )
      }

      // Drain high-volume child tables in small self-committing batches before
      // the FK cascade, so no single statement deletes millions of rows under lock.
      await workspaceLifecycleService.purgeWorkspaceHeavyData({
        deadlineAt,
        workspaceId: fencedWorkspace.id,
      })
      if (Date.now() >= deadlineAt) {
        throw new WorkspacePurgeIncompleteError(fencedWorkspace.id, "deadline")
      }

      // Export files hold stored objects the cascade would orphan.
      const exportFilePurge = await exportFileService.purgeWorkspace({
        deadlineAt,
        workspaceId: fencedWorkspace.id,
      })
      if (!exportFilePurge.complete) {
        throw new WorkspacePurgeIncompleteError(fencedWorkspace.id, "File")
      }

      // Staged temporary files hold stored objects the cascade would orphan.
      const fileUploadPurge = await temporaryFileService.purgeWorkspace({
        deadlineAt,
        workspaceId: fencedWorkspace.id,
      })
      if (!fileUploadPurge.complete) {
        throw new WorkspacePurgeIncompleteError(
          fencedWorkspace.id,
          "TemporaryFile",
        )
      }

      const postPurge = await contactInboxPostService.purgeWorkspace({
        workspaceId: fencedWorkspace.id,
      })
      if (!postPurge.complete) {
        throw new WorkspacePurgeIncompleteError(
          fencedWorkspace.id,
          "ContactInboxPost",
        )
      }

      const activityPurge = await contactActivityService.purgeWorkspace({
        workspaceId: fencedWorkspace.id,
      })
      if (!activityPurge.complete) {
        throw new WorkspacePurgeIncompleteError(
          fencedWorkspace.id,
          activityPurge.table ?? "ContactActivity",
        )
      }

      // Resolved before the final transaction, not inside it: the table has no
      // index, so the scan must not count against that transaction. It runs
      // under the purge timeouts (a slow or blocked scan defers the purge) and
      // before the deadline check below (a late scan cannot start the delete).
      // After the fence nothing can cancel or resubmit, so the row cannot change.
      const pendingDeletionLogId = await withPurgeTimeouts({
        table: "ResourceDeletionLog",
        workspaceId: fencedWorkspace.id,
        fn: (tx) =>
          resourceDeletionLogService.findPendingId({
            resource: workspaceDeletionTarget(fencedWorkspace.id),
            tx,
          }),
      })

      if (Date.now() >= deadlineAt) {
        throw new WorkspacePurgeIncompleteError(fencedWorkspace.id, "deadline")
      }

      const deletedWorkspace = await withPurgeTimeouts({
        table: "Workspace",
        workspaceId: fencedWorkspace.id,
        fn: async (tx) => {
          // A running template uninstall holds installation rows and then
          // waits for the copies' rows; the cascade below takes those rows
          // and, through the Template delete trigger, the installation rows:
          // they can deadlock. Defer to the next run while one holds a live
          // lease (an abandoned claim's lease expires). This narrows the
          // collision, it does not close it: an uninstall claimed right after
          // this check can still contend, and then Postgres aborts one side
          // (40P01) or the purge's lock timeout trips — both retried.
          if (
            await templateUninstallStateRepository.hasLiveUninstallTouchingWorkspace(
              fencedWorkspace.id,
              tx,
            )
          ) {
            throw new WorkspacePurgeIncompleteError(
              fencedWorkspace.id,
              "TemplateUninstall",
            )
          }
          // Every store write runs under this lock, so a listing cannot be
          // added between the check and the delete: it would otherwise be
          // cascaded away without a version bump. The wait is bounded by the
          // purge's lock_timeout.
          await templateStoreRepository.lockTenantStore(
            fencedWorkspace.tenantId,
            tx,
          )
          const hadStoreListings =
            await templateStoreRepository.hasListingsForWorkspace(
              fencedWorkspace.id,
              tx,
            )
          const deleted = await tx
            .delete(workspaceModel)
            .where(eq(workspaceModel.id, fencedWorkspace.id))
            .returning({
              id: workspaceModel.id,
              name: workspaceModel.name,
              deletionRequestedById: workspaceModel.deletionRequestedById,
              deletionRequestedAt: workspaceModel.deletionRequestedAt,
            })
          if (deleted[0]) {
            await workspaceDeletionRecordService.markPurged({
              workspaceId: fencedWorkspace.id,
              tx,
            })
            await completeWorkspaceDeletionLog({
              pendingLogId: pendingDeletionLogId,
              workspace: deleted[0],
              tx,
            })
            // The cascade hard-deleted this workspace's Templates and, with
            // them, their store listings: announce it (the last write) to the
            // cached store, only when there were listings.
            if (hadStoreListings) {
              await bumpTemplateStoreVersion(fencedWorkspace.tenantId, tx)
            }
          }
          return deleted
        },
      })
      if (!deletedWorkspace[0]) {
        throw new WorkspacePurgeIncompleteError(fencedWorkspace.id, "Workspace")
      }

      // Best-effort: never roll back a completed purge if release fails —
      // the post-loop reconciliation re-derives workspaces from source.
      await quotaEnforcementService
        .release({ userId: workspace.ownerId, metric: "workspaces" })
        .catch((err) => {
          logger.warn(
            {
              err,
              workspaceId: fencedWorkspace.id,
              ownerId: fencedWorkspace.ownerId,
            },
            "workspace-purge: workspace quota release failed",
          )
        })
      return fencedWorkspace
    } catch (err) {
      if (err instanceof WorkspacePurgeIncompleteError) {
        logger.info(
          { table: err.table, workspaceId: err.workspaceId },
          "workspace-purge: heavy data remains, deferring to next run",
        )
        return null
      }
      logger.error(
        {
          err,
          dbCause: describeDatabaseError(err),
          workspaceId: workspace.id,
        },
        "workspace-purge: teardown failed, deferring to next run",
      )
      return null
    }
  }

  private async acquirePurgeFence(
    workspaceId: string,
  ): Promise<DueWorkspace | null> {
    return await db.transaction(async (tx) => {
      const result = await tx.execute<
        DueWorkspace & {
          purgeStartedAt: Date | string | null
        }
      >(sql`
        SELECT "id", "ownerId", "tenantId", "purgeStartedAt"
        FROM "Workspace"
        WHERE "id" = ${workspaceId}::bigint
          AND (
            "purgeStartedAt" IS NOT NULL
            OR (
              "scheduledDeletionAt" IS NOT NULL
              AND "scheduledDeletionAt" < NOW()
            )
          )
        FOR UPDATE
      `)
      const workspace = result.rows[0]
      if (!workspace) {
        return null
      }

      if (!workspace.purgeStartedAt) {
        await tx
          .update(workspaceModel)
          .set({ purgeStartedAt: new Date() })
          .where(eq(workspaceModel.id, workspace.id))
      }

      return {
        id: workspace.id,
        ownerId: workspace.ownerId,
        tenantId: workspace.tenantId,
      }
    })
  }

  /**
   * Owner-derived tenant for a new workspace — never request/host-derived, so a
   * reseller's workspaces land in their tenant regardless of which host created
   * them. A sub-account inherits its own tenant; a reseller (a root user who owns
   * a tenant) gets that tenant; a plain platform user gets the root tenant.
   */
  async resolveTenantForOwner(creatorId: string): Promise<string> {
    const { userTenantId, ownedTenantId } =
      await this.loadOwnerTenancy(creatorId)
    return this.ownerTenantFrom(userTenantId, ownedTenantId)
  }

  /** One read of the owner's own tenant plus the tenant they own, shared by both resolvers. */
  private async loadOwnerTenancy(ownerId: string): Promise<{
    userTenantId: string | undefined
    ownedTenantId: string | undefined
  }> {
    const creator = await db.query.userModel.findFirst({
      where: { id: ownerId },
      columns: { tenantId: true },
    })
    const owned =
      creator && creator.tenantId !== ROOT_TENANT_ID
        ? undefined
        : await tenantService.findByOwner(ownerId)
    return { userTenantId: creator?.tenantId, ownedTenantId: owned?.id }
  }

  private ownerTenantFrom(
    userTenantId: string | undefined,
    ownedTenantId: string | undefined,
  ): string {
    if (userTenantId !== undefined && userTenantId !== ROOT_TENANT_ID) {
      return userTenantId
    }
    return ownedTenantId ?? ROOT_TENANT_ID
  }

  /**
   * Tenant for a new workspace. Sub-accounts always get their own tenant. A
   * reseller owner (a root user who owns a tenant) gets their tenant only when
   * the request came in on that tenant's host, otherwise the root tenant.
   * `hostTenantId` must be server-resolved; `undefined` (no request context,
   * e.g. worker/script) keeps the owner-derived tenant.
   */
  async resolveWorkspaceTenant(props: {
    ownerId: string
    hostTenantId?: string
  }): Promise<string> {
    const { userTenantId, ownedTenantId } = await this.loadOwnerTenancy(
      props.ownerId,
    )
    const ownerTenant = this.ownerTenantFrom(userTenantId, ownedTenantId)
    if (
      ownerTenant === ROOT_TENANT_ID ||
      props.hostTenantId === undefined ||
      (userTenantId !== undefined && userTenantId !== ROOT_TENANT_ID)
    ) {
      return ownerTenant
    }
    return props.hostTenantId === ownerTenant ? ownerTenant : ROOT_TENANT_ID
  }

  /**
   * `quotaConsumption`: pass it when `tx` is a caller-owned transaction. The
   * `workspaces` seat is consumed outside SQL, so if that transaction later
   * rolls back the caller must hand the seat back itself via
   * `compensateWorkspaceQuotaConsumption` (or `withQuotaCompensation`, which
   * calls it). The tracker is marked only once the workspace rows are
   * written — a failure before that is released inside this call.
   */
  async create(props: {
    data: typeof workspaceModel.$inferInsert
    createdBy: string
    tx?: DatabaseClient
    quotaConsumption?: WorkspaceQuotaConsumption
    /** Additional members (role `agent`) inserted alongside the owner, in the same transaction. Used by the admin console's "create workspace for an owner" flow. */
    members?: Array<{ userId: string; permissions: WorkspaceMemberPermissions }>
    /** False when the owner is not the one creating it (the admin console): their share-page choice stays out of it. */
    consumeInstallIntent?: boolean
    /** Tenant of the request host; lets a reseller owner pick tenant vs root. Ignored when `data.tenantId` is set. */
    hostTenantId?: string
  }): Promise<WorkspaceModel> {
    // First, so a creation refused below still ends the choice.
    const installIntentToken =
      props.consumeInstallIntent === false
        ? null
        : await templateInstallIntentService.take(props.createdBy)
    const insertProps = { ...props, installIntentToken }

    if (isCommunity()) {
      // Community edition allows exactly one workspace per owner. Serialize
      // the count-then-insert so concurrent create requests cannot both pass.
      const ownerId = props.data.ownerId ?? props.createdBy
      return await distributedLock.runExclusive({
        key: `workspace-limit:${ownerId}`,
        timeoutInSeconds: WORKSPACE_LIMIT_LOCK_TIMEOUT_SECONDS,
        fn: async (): Promise<WorkspaceModel> => {
          // Workspaces awaiting purge still count — conservative on purpose.
          const owned = await db.$count(
            workspaceModel,
            eq(workspaceModel.ownerId, ownerId),
          )
          if (owned >= COMMUNITY_MAX_WORKSPACES) {
            throw workspaceLimitReachedException()
          }
          return this.insertWorkspace(insertProps)
        },
      })
    }

    return await this.insertWorkspace(insertProps)
  }

  private async insertWorkspace(props: {
    data: typeof workspaceModel.$inferInsert
    createdBy: string
    tx?: DatabaseClient
    quotaConsumption?: WorkspaceQuotaConsumption
    members?: Array<{ userId: string; permissions: WorkspaceMemberPermissions }>
    installIntentToken: string | null
    hostTenantId?: string
  }): Promise<WorkspaceModel> {
    // This consume runs against `db`, not `tx`: if a caller wraps `create` in
    // its own transaction that later rolls back (e.g. a channel connect action),
    // the workspace seat is not released with it — that caller tracks it via
    // `props.quotaConsumption` and compensates from its own catch. A failure
    // inside `writeWorkspace` below is released right here instead.
    const consumed = await quotaEnforcementService.tryConsume({
      userId: props.createdBy,
      metric: "workspaces",
    })
    if (!consumed.ok) {
      throw limitReachedFor(
        consumed.level,
        "workspaces",
        workspaceLimitReachedException,
      )
    }

    // Filled by `writeWorkspace` as it goes, so the catch below knows which
    // live counters actually moved.
    const progress: WriteProgress = {
      teamMemberUsage: { liveIncrementedCount: 0 },
    }
    let newWorkspace: WorkspaceModel
    try {
      // Without a caller-owned `tx`, own one: the writes must be atomic so a
      // late failure (member insert, cache) cannot leave the Workspace row
      // behind while the seat below is handed back — that under-count would
      // let the owner exceed the plan limit until reconcile.
      newWorkspace = props.tx
        ? await this.writeWorkspace({ ...props, tx: props.tx, progress })
        : await db.transaction((tx) =>
            this.writeWorkspace({ ...props, tx, progress }),
          )
    } catch (err) {
      // Row written, then something later failed: the owner-member insert
      // also bumped the live `teamMembers` counter, so undo both. Row never
      // written: only the seat moved.
      await (progress.workspaceId
        ? compensateWorkspaceQuotaConsumption({
            consumed: true,
            userId: props.createdBy,
            workspaceId: progress.workspaceId,
            teamMembersLiveIncrementedCount:
              progress.teamMemberUsage.liveIncrementedCount,
          })
        : releaseWorkspaceSeat(props.createdBy))
      throw err
    }

    // Only meaningful with a caller-owned `tx`: with the owned transaction
    // above already committed there is nothing left for the caller to undo.
    // Marked before the cache bust so a failure there stays compensable.
    if (props.quotaConsumption && props.tx) {
      Object.assign(props.quotaConsumption, {
        consumed: true,
        userId: props.createdBy,
        workspaceId: newWorkspace.id,
        teamMembersLiveIncrementedCount:
          progress.teamMemberUsage.liveIncrementedCount,
      })
    }

    // Right after the owned transaction commits, before anything that could
    // throw: the staged install is durable, and the sweep recovers a lost
    // enqueue, so this only buys latency. A caller-owned transaction
    // dispatches itself after its own commit (`dispatchStagedInstalls`).
    if (!props.tx && progress.hasStagedInstall) {
      await dispatchStagedInstalls(newWorkspace.id)
    }

    // After the owned transaction commits: busting earlier would let a
    // concurrent read re-cache the owner's membership list without the new
    // workspace until the TTL.
    await this.invalidateCacheTags([
      workspaceMemberCacheTag(props.createdBy),
      ...(props.members ?? []).map((member) =>
        workspaceMemberCacheTag(member.userId),
      ),
      workspaceRosterCacheTag(newWorkspace.id),
    ])

    // Sanctioned exception: no workspaceId exists in the ALS actor yet at
    // this point, so this bypasses this.audit() with an explicit override.
    // Only fires when the caller didn't supply its own open transaction —
    // emitting while nested in one could log a workspace that later rolls
    // back. Here the owned transaction above has already committed.
    if (!props.tx) {
      await dispatchAuditRecord({
        userId: props.createdBy,
        workspaceId: newWorkspace.id,
        action: "create",
        detail: `created the workspace (#${newWorkspace.id})`,
      })
    }

    return newWorkspace
  }

  /** The row writes behind `insertWorkspace`, after the seat is consumed. Always runs on a transaction. */
  private async writeWorkspace(props: {
    data: typeof workspaceModel.$inferInsert
    createdBy: string
    tx: DatabaseClient
    progress: WriteProgress
    members?: Array<{ userId: string; permissions: WorkspaceMemberPermissions }>
    installIntentToken: string | null
    hostTenantId?: string
  }): Promise<WorkspaceModel> {
    const { data, tx } = props

    const tenantId =
      data.tenantId ??
      (await this.resolveWorkspaceTenant({
        ownerId: props.createdBy,
        hostTenantId: props.hostTenantId,
      }))
    const [newWorkspace] = await tx
      .insert(workspaceModel)
      .values({
        ...data,
        tenantId,
      })
      .returning()
    props.progress.workspaceId = newWorkspace.id

    await workspaceMemberService.create({
      tx,
      teamMemberUsage: props.progress.teamMemberUsage,
      data: {
        userId: props.createdBy,
        workspaceId: newWorkspace.id,
        role: workspaceMemberRoles.enum.owner,
        permissions: FULL_WORKSPACE_MEMBER_PERMISSIONS,
        notificationTypes: DEFAULT_MEMBER_NOTIFICATION_TYPES,
        notificationChannels: DEFAULT_MEMBER_NOTIFICATION_CHANNELS,
      },
    })

    // Admin-console "create workspace for an owner" flow attaches members in
    // the same transaction as the owner above, so a later failure (quota,
    // cache) rolls every member back with the workspace instead of leaving a
    // partially staffed workspace behind.
    for (const member of props.members ?? []) {
      await workspaceMemberService.create({
        tx,
        teamMemberUsage: props.progress.teamMemberUsage,
        data: {
          userId: member.userId,
          workspaceId: newWorkspace.id,
          role: workspaceMemberRoles.enum.agent,
          permissions: member.permissions,
          notificationTypes: DEFAULT_MEMBER_NOTIFICATION_TYPES,
          notificationChannels: DEFAULT_MEMBER_NOTIFICATION_CHANNELS,
        },
      })
    }

    await this.ensureMacRollup({
      workspaceId: newWorkspace.id,
      userId: props.createdBy,
      tx,
    })

    // A share page's template takes the place of the tenant's default.
    const stagedFromShareLink = props.installIntentToken
      ? await stageSharedTemplateInstall(tx, {
          workspaceId: newWorkspace.id,
          tenantId,
          createdBy: props.createdBy,
          shareToken: props.installIntentToken,
        })
      : null
    props.progress.hasStagedInstall =
      (stagedFromShareLink ??
        (await stageTenantDefaultInstall(tx, {
          workspaceId: newWorkspace.id,
          tenantId,
        }))) !== null

    return newWorkspace
  }

  private async ensureMacRollup(props: {
    workspaceId: string
    userId: string
    tx: DatabaseClient
  }): Promise<void> {
    try {
      const quota = await userQuotaService.getForUser(props.userId)
      if (!quota?.periodStart) {
        return
      }

      const { start, end } = eventUsageMonth(
        new Date(),
        toUsageAccount(quota, quota.periodStart),
      )

      // Behind a SAVEPOINT (nested `tx.transaction`, as in
      // `template/adapters/naming.ts`): this write is optional and its error
      // is swallowed below, but a failed statement on the owning transaction
      // would leave Postgres' transaction aborted — the caller's COMMIT then
      // silently becomes ROLLBACK while `create` reports success. The
      // savepoint confines the failure to this one statement.
      await props.tx.transaction((savepointTx) =>
        macRepository.ensureWorkspaceMac(
          [
            {
              workspaceId: props.workspaceId,
              periodStart: start,
              periodEnd: end,
            },
          ],
          savepointTx,
        ),
      )
    } catch (error) {
      logger.error(
        { err: error, workspaceId: props.workspaceId, userId: props.userId },
        "Failed to pre-provision WorkspaceMac",
      )
    }
  }
}

export const workspaceService = new WorkspaceService()

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return []
  }

  const indexedItems = items.map((item, index) => ({ index, item }))
  const results = new Array<R>(indexedItems.length)
  let nextIndex = 0
  const workerCount = Math.min(Math.max(1, concurrency), indexedItems.length)

  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < indexedItems.length) {
      const currentIndex = nextIndex
      const entry = indexedItems[currentIndex]
      nextIndex += 1

      if (entry) {
        results[entry.index] = await mapper(entry.item)
      }
    }
  })

  await Promise.all(workers)
  return results
}

function isNonNull<T>(value: T | null): value is T {
  return value !== null
}
