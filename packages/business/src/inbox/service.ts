import {
  and,
  type DatabaseClient,
  db,
  eq,
  inArray,
  ne,
  relationsFilterToSQL,
} from "@chatbotx.io/database/client"
import {
  type ChannelType,
  channelTypes,
  type InboxDisconnectReason,
  inboxStatuses,
} from "@chatbotx.io/database/partials"
import {
  aiHandoverBulkRunRepository,
  aiHandoverSettingsRepository,
  channelPostSyncRepository,
  type InboxChannelOption,
  inboxRepository,
} from "@chatbotx.io/database/repositories"
import { inboxModel } from "@chatbotx.io/database/schema"
import type {
  InboxModel,
  InboxWithIntegrations,
  IntegrationMessengerModel,
  IntegrationWhatsappModel,
} from "@chatbotx.io/database/types"
import { getPaginationWithDefaults } from "@chatbotx.io/database/utils"
import { createId } from "@chatbotx.io/utils"
import { isPostSyncChannel } from "@chatbotx.io/utils/channel"
import { BaseService } from "../base.service"
import {
  releaseParkedChannelPostSync,
  resetChannelPostSyncAfterAuthChange,
} from "../channel-post/sync-reset"
import {
  channelLimitReachedException,
  limitReachedFor,
  notFoundException,
} from "../errors"
import { projectIntegrationSmtp } from "../integration-smtp/resource"
import { logger } from "../logger"
import { quotaEnforcementService } from "../quota-enforcement/service"
import { type IdLabel, selectLabelsByIds } from "../select-labels-by-ids"
import { workspaceUsageService } from "../workspace-usage/service"
import { projectIntegrationSecrets } from "./project-integration-secrets"
import type {
  AnalyticsFilterOption,
  ListAllConnectedInboxesRequest,
  ListAllConnectedInboxesResponse,
  ListInboxContactCountsResponse,
  ListInboxesRequest,
  ListInboxesResponse,
} from "./schema"

type InboxWhere = Partial<{
  id: string
  workspaceId: string
  channel: ChannelType
  sourceId: string
}>

export type BroadcastInboxResolutionInput = {
  workspaceId: string
  channels?: ChannelType[] | null
  /**
   * Explicit target inboxes of a multi-page broadcast; wins over the legacy
   * integration ids whenever it is given. An empty list is a real scope
   * (every page is gone — nobody), not "not applicable".
   */
  inboxIds?: string[] | null
  integrationWhatsappId?: string | null
  integrationMessengerId?: string | null
}

/** Returns the resolved inbox ids, or `null` when the strategy does not apply to the input. */
type BroadcastInboxStrategy = (
  input: BroadcastInboxResolutionInput,
) => Promise<string[] | null>

class InboxService extends BaseService {
  static readonly withIntegrations = {
    integrationWhatsapp: true,
    integrationWebchat: true,
    integrationMessenger: true,
    integrationInstagram: true,
    integrationThreads: true,
    integrationZalo: true,
    integrationLine: true,
    integrationZaloPersonal: true,
    integrationTiktokPersonal: true,
    integrationTelegram: true,
    integrationSmtp: true,
    integrationTiktok: true,
    integrationVoice: true,
    integrationSms: true,
  }

  /**
   * `withIntegrations` plus the SMS number's Messaging Service row, which holds
   * the encrypted Twilio Auth Token. Only workspace teardown needs it; the
   * result must never reach a client (use `withIntegrations` + `projectIntegrationSecrets`).
   */
  static readonly withIntegrationsAndSmsService = {
    ...InboxService.withIntegrations,
    integrationSms: { with: { service: true } },
  }

  /**
   * Connected inboxes of a workspace. Shared by `list` and
   * `listAllConnectedByWorkspace` so the page query, its row count, and the
   * unpaginated variant can never filter on different criteria.
   */
  private static connectedWhere(workspaceId: string) {
    return {
      workspaceId,
      status: inboxStatuses.enum.connected,
    }
  }

  private static integrationsWith(includes: ListInboxesRequest["includes"]) {
    return includes?.includes("integration")
      ? InboxService.withIntegrations
      : undefined
  }

  async list(input: ListInboxesRequest): Promise<ListInboxesResponse> {
    const where = InboxService.connectedWhere(input.workspaceId)

    const pagination = getPaginationWithDefaults(input)
    const [data, totalRows] = await Promise.all([
      db.query.inboxModel.findMany({
        ...pagination,
        where,
        with: InboxService.integrationsWith(input.includes),
      }),
      db.$count(inboxModel, relationsFilterToSQL(inboxModel, where)),
    ])

    const limit = input.perPage ?? 10
    const pageCount = Math.ceil(totalRows / limit)

    return {
      data: projectIntegrationSecrets(projectIntegrationSmtp(data)),
      pageCount,
    }
  }

  /**
   * Every connected inbox of a workspace, unpaginated. `list` caps at
   * `maxLimit` (50) rows; a workspace with more connected inboxes than that
   * would silently lose the rest, which is why any caller that must see the
   * complete set (the builder inbox store, and through it the broadcast page
   * picker) uses this. Eager-loads integrations only when asked, matching
   * `list`'s `includes` contract.
   */
  async listAllConnectedByWorkspace(
    input: ListAllConnectedInboxesRequest,
  ): Promise<ListAllConnectedInboxesResponse> {
    const data = await db.query.inboxModel.findMany({
      where: InboxService.connectedWhere(input.workspaceId),
      with: InboxService.integrationsWith(input.includes),
    })

    return { data: projectIntegrationSecrets(projectIntegrationSmtp(data)) }
  }

  /** Contact total per inbox of the workspace (inboxes with none are left out). */
  async listContactCounts(
    workspaceId: string,
  ): Promise<ListInboxContactCountsResponse> {
    return {
      data: await inboxRepository.listContactCountsByWorkspace(workspaceId),
    }
  }

  /**
   * The workspace's connected inboxes as lean options for the analytics Channel
   * and Inbox filters. Unpaginated, unlike `list`: a row is three short columns.
   */
  async listAnalyticsFilterOptions(
    workspaceId: string,
  ): Promise<AnalyticsFilterOption[]> {
    const rows = await inboxRepository.listAnalyticsOptionsByWorkspace({
      workspaceId,
    })
    // `Inbox.channel` is plain text in the database; only known channels are
    // offered as filter options.
    return rows.flatMap((row) => {
      const channel = channelTypes.safeParse(row.channel)
      return channel.success ? [{ ...row, channel: channel.data }] : []
    })
  }

  async listWithIntegrationsByWorkspace(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<InboxWithIntegrations[]> {
    return await tx.query.inboxModel.findMany({
      where: {
        workspaceId,
      },
      with: InboxService.withIntegrationsAndSmsService,
    })
  }

  /**
   * Bounded id/name options for a channel-filtered select (e.g. the Calls
   * page's inbox filter). Thin pass-through to the repository — no caching
   * here, matching find()'s deliberately disabled cache, since nothing in this
   * service currently invalidates an inbox-scoped cache tag on write.
   */
  async listChannelOptionsByWorkspace(input: {
    workspaceId: string
    channel: ChannelType
  }): Promise<InboxChannelOption[]> {
    return await inboxRepository.listOptionsByWorkspaceAndChannel(input)
  }

  async find(props: { where: InboxWhere }): Promise<InboxModel | undefined> {
    const { where } = props
    // return await withCache(
    //   `inbox:${JSON.stringify(props.where)}`,
    //   async () =>
    return await db.query.inboxModel.findFirst({
      where,
    })
    //   {
    //     tags: ["inboxes"],
    //   },
    // )
  }

  async findByIdOrFail(props: {
    workspaceId: string
    id: string
  }): Promise<InboxModel> {
    const inbox = await this.find({
      where: { id: props.id, workspaceId: props.workspaceId },
    })
    if (!inbox) {
      throw notFoundException("Inbox not found")
    }
    return inbox
  }

  async updateMarkReadOnOutbound(props: {
    workspaceId: string
    id: string
    enabled: boolean
  }): Promise<InboxModel> {
    const [inbox] = await db
      .update(inboxModel)
      .set({ markReadOnOutbound: props.enabled })
      .where(
        and(
          eq(inboxModel.id, props.id),
          eq(inboxModel.workspaceId, props.workspaceId),
        ),
      )
      .returning()

    if (!inbox) {
      throw notFoundException("Inbox not found")
    }

    return inbox
  }

  /**
   * Workspace-scoped generalization of `findWithIntegrationsById` — callers
   * that already have a `workspaceId` (e.g. `ContactScanService`) should
   * prefer this so a forged/foreign `id` can never resolve into another
   * tenant's inbox. `findWithIntegrationsById` stays for its existing
   * unscoped callers.
   */
  async findWithIntegrations(props: {
    where: InboxWhere
  }): Promise<InboxWithIntegrations | undefined> {
    return await db.query.inboxModel.findFirst({
      where: props.where,
      with: InboxService.withIntegrations,
    })
  }

  async findWithIntegrationsById(props: {
    id: string
  }): Promise<InboxWithIntegrations | undefined> {
    return await db.query.inboxModel.findFirst({
      where: { id: props.id },
      with: InboxService.withIntegrations,
    })
  }

  /**
   * Whether the workspace has ever connected an inbox on any of channels.
   * Deliberately ignores Inbox.status, so a disconnected-but-once-connected
   * channel still counts, matching the grandfathering rule the settings
   * accordion applies. LIMIT 1 keys off Inbox_workspaceId_idx.
   */
  async hasAnyChannel(props: {
    workspaceId: string
    channels: readonly ChannelType[]
  }): Promise<boolean> {
    if (props.channels.length === 0) {
      return false
    }
    const row = await db
      .select({ id: inboxModel.id })
      .from(inboxModel)
      .where(
        and(
          eq(inboxModel.workspaceId, props.workspaceId),
          inArray(inboxModel.channel, [...props.channels]),
        ),
      )
      .limit(1)
    return row.length > 0
  }

  /**
   * Distinct channel types the workspace has a connected inbox for. Used to
   * grandfather already-connected channels back into the settings accordion
   * even when a platform admin / white-label owner has since hidden that
   * channel from *new* creation — hiding must never make an existing
   * connection disappear from the UI.
   */
  async distinctConnectedChannels(workspaceId: string): Promise<ChannelType[]> {
    const rows = await db
      .selectDistinct({ channel: inboxModel.channel })
      .from(inboxModel)
      .where(
        and(
          eq(inboxModel.workspaceId, workspaceId),
          eq(inboxModel.status, inboxStatuses.enum.connected),
        ),
      )
    return rows
      .map((row) => row.channel)
      .filter((channel): channel is ChannelType =>
        channelTypes.options.includes(channel as ChannelType),
      )
  }

  /**
   * Inbox ids a broadcast audience is scoped to. Strategies run in priority
   * order and the first applicable one wins: explicit target inboxes (multi-
   * page broadcasts), then the legacy single-integration columns, then the
   * channel list. Each strategy returns `null` when its input is absent so the
   * next one is consulted.
   */
  private readonly broadcastInboxStrategies: readonly BroadcastInboxStrategy[] =
    [
      (input) => this.resolveExplicitBroadcastInboxIds(input),
      (input) =>
        this.resolveIntegrationInboxId(
          input.workspaceId,
          input.integrationWhatsappId,
          (where) =>
            db.query.integrationWhatsappModel.findFirst({
              where,
              columns: { inboxId: true },
            }),
        ),
      (input) =>
        this.resolveIntegrationInboxId(
          input.workspaceId,
          input.integrationMessengerId,
          (where) =>
            db.query.integrationMessengerModel.findFirst({
              where,
              columns: { inboxId: true },
            }),
        ),
      (input) => this.resolveChannelBroadcastInboxIds(input),
    ]

  async resolveBroadcastInboxIds(
    input: BroadcastInboxResolutionInput,
  ): Promise<string[]> {
    for (const strategy of this.broadcastInboxStrategies) {
      const inboxIds = await strategy(input)
      if (inboxIds) {
        return inboxIds
      }
    }
    return []
  }

  /**
   * Only the `channel` narrowing of an inbox lookup. An explicit
   * "omnichannel" selection means every inbox; no channel at all means the
   * caller decides (a channel-driven audience targets nobody, an explicit
   * inbox list is simply not narrowed).
   */
  private buildBroadcastChannelWhere(
    channels: ChannelType[] | null | undefined,
  ): { channel?: ChannelType | { in: ChannelType[] } } {
    const distinct = Array.from(new Set(channels ?? []))
    if (
      distinct.length === 0 ||
      distinct.includes(channelTypes.enum.omnichannel)
    ) {
      return {}
    }
    return {
      channel: distinct.length === 1 ? distinct[0] : { in: distinct },
    }
  }

  // Foreign or cross-channel ids are dropped rather than rejected: the
  // audience simply excludes them, and the write path validates ownership
  // up front (`broadcastService.assertBroadcastTargetsOwned`).
  private async resolveExplicitBroadcastInboxIds(
    input: BroadcastInboxResolutionInput,
  ): Promise<string[] | null> {
    const { inboxIds } = input
    if (!inboxIds) {
      return null
    }
    if (inboxIds.length === 0) {
      return []
    }

    const inboxes = await db.query.inboxModel.findMany({
      where: {
        workspaceId: input.workspaceId,
        id: { in: inboxIds },
        ...this.buildBroadcastChannelWhere(input.channels),
      },
      columns: { id: true },
    })
    return inboxes.map((inbox) => inbox.id)
  }

  /** Legacy single-integration columns: the integration's own inbox, or nobody when it is not the workspace's. */
  private async resolveIntegrationInboxId(
    workspaceId: string,
    integrationId: string | null | undefined,
    findIntegration: (where: {
      id: string
      workspaceId: string
    }) => Promise<{ inboxId: string } | undefined>,
  ): Promise<string[] | null> {
    if (!integrationId) {
      return null
    }
    const integration = await findIntegration({
      id: integrationId,
      workspaceId,
    })
    return integration ? [integration.inboxId] : []
  }

  private async resolveChannelBroadcastInboxIds(
    input: BroadcastInboxResolutionInput,
  ): Promise<string[] | null> {
    // No channel specified -> no audience. Only an explicit "omnichannel"
    // selection means "all inboxes"; a missing/unknown channel should target
    // nobody rather than silently blast every inbox.
    if ((input.channels ?? []).length === 0) {
      return []
    }

    const inboxes = await db.query.inboxModel.findMany({
      where: {
        workspaceId: input.workspaceId,
        ...this.buildBroadcastChannelWhere(input.channels),
      },
      columns: { id: true },
    })
    return inboxes.map((inbox) => inbox.id)
  }

  /**
   * `skipQuota` bypasses this method's own `tryConsume`/`increment` for a
   * brand-new inbox — used only by `ConnectionService.connectTargets`
   * (`@chatbotx.io/connections`), which activates the Connection through
   * `connectionStateService.transition` right after this call: `transition`
   * owns the quota edge for that path, so consuming here too would charge
   * the workspace twice for one new channel. Every other caller leaves it
   * `false` (default) and keeps today's behaviour unchanged.
   */
  async create(props: {
    data: Omit<typeof inboxModel.$inferInsert, "id"> & { id?: string }
    ownerId: string
    tx?: DatabaseClient
    skipQuota?: boolean
  }): Promise<{ inbox: InboxModel; wasCreated: boolean }> {
    const { data, ownerId, tx = db, skipQuota = false } = props

    const existing = await tx.query.inboxModel.findFirst({
      where: {
        workspaceId: data.workspaceId,
        channel: data.channel,
        ...(data.sourceId ? { sourceId: data.sourceId } : {}),
      },
    })

    if (existing) {
      if (existing.status === inboxStatuses.enum.disconnected) {
        if (!skipQuota) {
          await this.consumeChannelQuota(ownerId)
        }

        const [updated] = await tx
          .update(inboxModel)
          .set({
            status: inboxStatuses.enum.connected,
            name: data.name,
            disconnectedAt: null,
            disconnectReason: null,
          })
          .where(eq(inboxModel.id, existing.id))
          .returning()

        // Idempotent: a row that never existed (inbox made before post sync) is created.
        await this.ensurePostSyncRow(updated, tx)
        // The same page is connected again: its post sync, parked as not
        // connected or failed while the inbox was off, is due again.
        await resetChannelPostSyncAfterAuthChange(
          { inboxId: existing.id, workspaceId: data.workspaceId },
          tx,
        )

        if (!skipQuota) {
          await this.creditChannelUsage(data.workspaceId)
        }

        return { inbox: updated, wasCreated: true }
      }
      return { inbox: existing, wasCreated: false }
    }

    if (!skipQuota) {
      await this.consumeChannelQuota(ownerId)
    }

    const [inbox] = await tx
      .insert(inboxModel)
      .values({ id: data.id ?? createId(), ...data })
      .returning()

    await this.ensurePostSyncRow(inbox, tx)

    if (!skipQuota) {
      await this.creditChannelUsage(data.workspaceId)
    }

    return { inbox, wasCreated: true }
  }

  /** An inbox whose posts are synced gets its post-sync row with the inbox, in the same transaction. */
  private async ensurePostSyncRow(
    inbox: Pick<InboxModel, "channel" | "id" | "workspaceId">,
    tx: DatabaseClient,
  ): Promise<void> {
    if (!isPostSyncChannel(inbox.channel)) {
      return
    }
    await channelPostSyncRepository.ensureRows(
      {
        inboxes: [{ channel: inbox.channel, id: inbox.id }],
        now: new Date(),
        workspaceId: inbox.workspaceId,
      },
      tx,
    )
  }

  /** Authoritative `channels` quota gate shared by `create`'s fresh-insert and revive branches. */
  private async consumeChannelQuota(ownerId: string): Promise<void> {
    const consumed = await quotaEnforcementService.tryConsume({
      userId: ownerId,
      metric: "channels",
    })
    if (!consumed.ok) {
      throw limitReachedFor(
        consumed.level,
        "channels",
        channelLimitReachedException,
      )
    }
  }

  /** Display-only breakdown credit mirroring `consumeChannelQuota`; never lets a failure undo the quota unit already consumed above. */
  private async creditChannelUsage(workspaceId: string): Promise<void> {
    await workspaceUsageService
      .increment(workspaceId, "channels")
      .catch((err) => {
        logger.warn(
          { err, workspaceId },
          "workspace usage channel increment failed",
        )
      })
  }

  async disconnect(props: {
    inboxId: string
    ownerId: string
    workspaceId: string
    reason: InboxDisconnectReason
    tx?: DatabaseClient
  }): Promise<void> {
    const client = props.tx ?? db

    await client
      .update(inboxModel)
      .set({
        status: inboxStatuses.enum.disconnected,
        disconnectedAt: new Date(),
        disconnectReason: props.reason,
      })
      .where(
        and(
          eq(inboxModel.id, props.inboxId),
          eq(inboxModel.workspaceId, props.workspaceId),
        ),
      )
    // Whatever the channel, a disconnected Page must not keep a bulk AI
    // hand-over running: stop it in the same transaction as the disconnect.
    const ref = { workspaceId: props.workspaceId, inboxId: props.inboxId }
    if (await aiHandoverSettingsRepository.lockExisting(ref, client)) {
      await aiHandoverBulkRunRepository.cancelLive(ref, client)
    }

    // Best-effort: never block/roll back the disconnect if release fails, the
    // nightly reconcile self-heals.
    await quotaEnforcementService
      .release({ userId: props.ownerId, metric: "channels" })
      .catch((err) => {
        logger.warn(
          { err, inboxId: props.inboxId, ownerId: props.ownerId },
          "inbox disconnect: channel quota release failed",
        )
      })

    // Display-only breakdown, mirroring the `contacts` release. Never let a
    // failure here affect the authoritative counter released above.
    await workspaceUsageService
      .decrement(props.workspaceId, "channels")
      .catch((err) => {
        logger.warn(
          { err, inboxId: props.inboxId, workspaceId: props.workspaceId },
          "inbox disconnect: workspace usage channel decrement failed",
        )
      })
  }

  /**
   * Temporary counterpart of `disconnect`'s pre-backfill fallback above:
   * resumes an `Inbox` row `tenantService.suspend()` paused directly (no
   * `Connection` row existed yet to route the pause through the engine) by
   * re-consuming the `channels` quota unit that disconnect released, then
   * mirroring the row back to `connected` — the same shape
   * `connectionStateService.transition`'s `teardown.resume` edge produces
   * for a backfilled connection. Throws `channelLimitReachedException` when
   * the owner's quota is exhausted, same as `create` above; the caller
   * (`tenantService.reactivate`) must catch it per-row so one exhausted
   * owner doesn't abort the rest of the sweep. Remove alongside
   * `inboxRepository.listTenantSuspendedWithoutConnectionByOwner` once the
   * `Connection` backfill's `--verify` is 0.
   */
  async resumeTenantSuspended(props: {
    inboxId: string
    workspaceId: string
    ownerId: string
    tx?: DatabaseClient
  }): Promise<void> {
    const client = props.tx ?? db

    const consumed = await quotaEnforcementService.tryConsume({
      userId: props.ownerId,
      metric: "channels",
    })
    if (!consumed.ok) {
      throw limitReachedFor(
        consumed.level,
        "channels",
        channelLimitReachedException,
      )
    }

    try {
      await client
        .update(inboxModel)
        .set({
          status: inboxStatuses.enum.connected,
          disconnectedAt: null,
          disconnectReason: null,
        })
        .where(
          and(
            eq(inboxModel.id, props.inboxId),
            eq(inboxModel.workspaceId, props.workspaceId),
          ),
        )
      await releaseParkedChannelPostSync(
        { inboxId: props.inboxId, workspaceId: props.workspaceId },
        client,
      )
      if (props.tx) {
        // On the caller's transaction, so a rollback undoes the usage row with
        // it and the caller's compensation (`rollback`) only corrects Redis. A
        // failed write has already aborted that transaction, so it is not
        // swallowed: the catch below gives the quota unit back.
        await workspaceUsageService.increment(
          props.workspaceId,
          "channels",
          1,
          props.tx,
        )
      }
    } catch (err) {
      // The unit was consumed above; the inbox never came back, so give it
      // back instead of leaking one until the nightly reconcile.
      await quotaEnforcementService
        .release({ userId: props.ownerId, metric: "channels" })
        .catch((releaseErr) => {
          logger.error(
            { err: releaseErr, inboxId: props.inboxId },
            "inbox resume: could not release channel quota after a failed resume",
          )
        })
      throw err
    }

    if (props.tx) {
      return
    }
    // Display-only breakdown, mirroring `create`'s increment. Never let a
    // failure here affect the authoritative quota unit already consumed above.
    await workspaceUsageService
      .increment(props.workspaceId, "channels")
      .catch((err) => {
        logger.warn(
          { err, inboxId: props.inboxId, workspaceId: props.workspaceId },
          "inbox resume: workspace usage channel increment failed",
        )
      })
  }

  async isConnected(props: {
    channel: string
    sourceId: string
    workspaceId: string
    tx?: DatabaseClient
  }): Promise<boolean> {
    const client = props.tx ?? db
    const [row] = await client
      .select({ id: inboxModel.id })
      .from(inboxModel)
      .where(
        and(
          eq(inboxModel.channel, props.channel),
          eq(inboxModel.sourceId, props.sourceId),
          ne(inboxModel.workspaceId, props.workspaceId),
          eq(inboxModel.status, inboxStatuses.enum.connected),
        ),
      )
      .limit(1)
    return !!row
  }

  /**
   * Inbox + `integrationMessenger` relation, with an explicit return type so
   * the relation survives inference (a bare `typeof db.query.inboxModel
   * .findFirst` with no call resolves to the no-`with` overload and drops
   * the relation — see `messenger-template-handler.ts`'s prior local
   * workaround). Unscoped by `id` only — safe today because its sole caller
   * (`messenger-template-handler.ts`) receives `inboxId` from a
   * webhook-resolved, already workspace-scoped context and has no
   * `workspaceId` in scope to filter by.
   */
  async findWithIntegrationMessengerByIdUnscoped(props: {
    id: string
    tx?: DatabaseClient
  }): Promise<
    | (InboxModel & { integrationMessenger: IntegrationMessengerModel | null })
    | undefined
  > {
    const { id, tx = db } = props
    return await tx.query.inboxModel.findFirst({
      where: { id },
      with: { integrationMessenger: true },
    })
  }

  /**
   * Inbox + `integrationWhatsapp` relation — same explicit-return-type
   * reasoning as above. Unscoped by `id` only — safe today because its sole
   * caller (`wa-template-handler.ts`) receives `inboxId` from a
   * webhook-resolved, already workspace-scoped context and has no
   * `workspaceId` in scope to filter by.
   */
  async findWithIntegrationWhatsappByIdUnscoped(props: {
    id: string
    tx?: DatabaseClient
  }): Promise<
    | (InboxModel & { integrationWhatsapp: IntegrationWhatsappModel | null })
    | undefined
  > {
    const { id, tx = db } = props
    return await tx.query.inboxModel.findFirst({
      where: { id },
      with: { integrationWhatsapp: true },
    })
  }

  /** One inbox of the workspace with its WhatsApp number, if it has one. */
  async findWithIntegrationWhatsappById(props: {
    id: string
    workspaceId: string
  }): Promise<
    | (InboxModel & { integrationWhatsapp: IntegrationWhatsappModel | null })
    | undefined
  > {
    return await db.query.inboxModel.findFirst({
      where: { id: props.id, workspaceId: props.workspaceId },
      with: { integrationWhatsapp: true },
    })
  }

  /** Existing rows only, including disconnected inboxes. */
  async listLabelsByIds(input: {
    workspaceId: string
    ids: string[]
  }): Promise<IdLabel[]> {
    return await selectLabelsByIds(inboxModel, input)
  }
}
export const inboxService = new InboxService()
