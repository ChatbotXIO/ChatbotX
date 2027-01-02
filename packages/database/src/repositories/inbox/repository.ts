import { and, type DatabaseClient, db, eq, isNull, lt, or } from "../../client"
import { type ChannelType, inboxStatuses } from "../../partials"
import { THREAD_CONTROL_SEEN_REFRESH_MS } from "../../partials/thread-control"
import {
  connectionModel,
  inboxContactStatsModel,
  inboxModel,
  integrationInstagramModel,
  integrationLineModel,
  integrationMessengerModel,
  integrationTelegramModel,
  integrationThreadsModel,
  integrationTiktokModel,
  integrationWhatsappModel,
  integrationZaloModel,
  workspaceModel,
} from "../../schema"
import type { InboxModel } from "../../types"

export type InboxChannelOption = { id: string; name: string }

/**
 * Channel integration tables whose `name` mirrors the account name the
 * channel reports (the ones a live health read can rename).
 */
const NAMED_INTEGRATION_TABLES = {
  instagram: integrationInstagramModel,
  line: integrationLineModel,
  messenger: integrationMessengerModel,
  telegram: integrationTelegramModel,
  threads: integrationThreadsModel,
  tiktok: integrationTiktokModel,
  whatsapp: integrationWhatsappModel,
  zalo: integrationZaloModel,
} as const

export type RenamableChannel = keyof typeof NAMED_INTEGRATION_TABLES

export const isRenamableChannel = (
  channel: string,
): channel is RenamableChannel => channel in NAMED_INTEGRATION_TABLES

export type InboxContactCountRow = { inboxId: string; totalContacts: number }

export type InboxAnalyticsOption = {
  id: string
  name: string
  channel: string
}

/**
 * Reads of the `Inbox` row itself. The richer inbox reads (with integrations,
 * with caching) live in `inboxService`; this exists so a worker handler can
 * resolve one inbox by id without pulling the service's module graph.
 */
export type InboxIdentity = {
  id: string
  name: string
  channel: string
  status: string
}

/** An inbox identity with the id the channel knows the account by (`Inbox.sourceId`: a Messenger inbox's Facebook Page id). */
export type InboxSourceIdentity = InboxIdentity & { sourceId: string }

export const inboxRepository = {
  /**
   * The workspace's inboxes among `ids`, as the lean identity a template
   * manifest needs (never credentials or integration rows).
   */
  async listIdentitiesByIds(
    input: { workspaceId: string; ids: readonly string[] },
    tx: DatabaseClient = db,
  ): Promise<InboxSourceIdentity[]> {
    if (input.ids.length === 0) {
      return []
    }
    return await tx.query.inboxModel.findMany({
      columns: {
        id: true,
        name: true,
        channel: true,
        status: true,
        sourceId: true,
      },
      where: { workspaceId: input.workspaceId, id: { in: [...input.ids] } },
    })
  },

  /**
   * Every inbox of one channel in the workspace, connected or not (an ad
   * report still lists the ads of a Page whose inbox was disconnected).
   */
  async listIdentitiesByChannel(
    input: { workspaceId: string; channel: string },
    tx: DatabaseClient = db,
  ): Promise<InboxSourceIdentity[]> {
    return await tx.query.inboxModel.findMany({
      columns: {
        id: true,
        name: true,
        channel: true,
        status: true,
        sourceId: true,
      },
      where: { workspaceId: input.workspaceId, channel: input.channel },
    })
  },

  /**
   * The connected inboxes of every workspace in `workspaceIds` on any of
   * `channels`, for a binding picker — one query however many workspaces there
   * are, so a user with many workspaces costs the same as one with a single one.
   */
  async listConnectedIdentitiesByChannels(
    input: { workspaceIds: readonly string[]; channels: readonly string[] },
    tx: DatabaseClient = db,
  ): Promise<(InboxIdentity & { workspaceId: string })[]> {
    if (input.channels.length === 0 || input.workspaceIds.length === 0) {
      return []
    }
    return await tx.query.inboxModel.findMany({
      columns: {
        id: true,
        name: true,
        channel: true,
        status: true,
        workspaceId: true,
      },
      where: {
        workspaceId: { in: [...input.workspaceIds] },
        status: inboxStatuses.enum.connected,
        channel: { in: [...input.channels] },
      },
      orderBy: { name: "asc" },
    })
  },

  /**
   * The id of the inbox of one channel account in a workspace (unique per
   * channel and source id), whatever its status: a teardown must find an
   * inbox that is already disconnected.
   */
  async findIdByChannelSource(input: {
    workspaceId: string
    channel: string
    sourceId: string
    tx?: DatabaseClient
  }): Promise<string | null> {
    const { tx = db } = input
    const [row] = await tx
      .select({ id: inboxModel.id })
      .from(inboxModel)
      .where(
        and(
          eq(inboxModel.workspaceId, input.workspaceId),
          eq(inboxModel.channel, input.channel),
          eq(inboxModel.sourceId, input.sourceId),
        ),
      )
      .limit(1)
    return row?.id ?? null
  },

  async findById(input: {
    id: string
    tx?: DatabaseClient
  }): Promise<InboxModel | undefined> {
    const { tx = db } = input
    return await tx.query.inboxModel.findFirst({
      where: { id: input.id },
    })
  },

  /**
   * Locks one inbox row (`FOR NO KEY UPDATE`) and returns its identity and
   * status. Callers must pass an open transaction: the lock lasts until it
   * ends, so two concurrent disconnects of one inbox serialize on it.
   * Deliberately not `FOR UPDATE`, which would also block the `FOR KEY SHARE`
   * taken by every message or contact insert that references the inbox.
   */
  async findByIdForUpdate(
    input: { id: string; workspaceId: string },
    tx: DatabaseClient,
  ): Promise<InboxIdentity | undefined> {
    const [row] = await tx
      .select({
        id: inboxModel.id,
        name: inboxModel.name,
        channel: inboxModel.channel,
        status: inboxModel.status,
      })
      .from(inboxModel)
      .where(
        and(
          eq(inboxModel.id, input.id),
          eq(inboxModel.workspaceId, input.workspaceId),
        ),
      )
      .for("no key update")
    return row
  },

  /**
   * Bounded id/name projection scoped by `workspaceId` and `channel` at the query
   * level. Used by the Calls page's inbox filter instead of
   * `inboxService.listWithIntegrationsByWorkspace`, which eager-loads all nine
   * credential-bearing integration relations just to discard non-whatsapp rows.
   */
  async listOptionsByWorkspaceAndChannel(input: {
    workspaceId: string
    channel: ChannelType
    tx?: DatabaseClient
  }): Promise<InboxChannelOption[]> {
    const { tx = db } = input
    return await tx.query.inboxModel.findMany({
      columns: { id: true, name: true },
      where: { workspaceId: input.workspaceId, channel: input.channel },
    })
  },

  /**
   * The workspace's connected inboxes as a three-column projection for the
   * analytics Channel and Inbox filters. A disconnected inbox has lost its
   * integration, so it is not offered; its past events still count under "All".
   * No integration relations are loaded.
   */
  /**
   * Stores the account name the channel now reports on both the inbox and its
   * integration row, in one transaction so the two never disagree.
   */
  async renameWithIntegration(input: {
    workspaceId: string
    inboxId: string
    channel: RenamableChannel
    name: string
  }): Promise<void> {
    const table = NAMED_INTEGRATION_TABLES[input.channel]
    await db.transaction(async (tx) => {
      await tx
        .update(inboxModel)
        .set({ name: input.name })
        .where(
          and(
            eq(inboxModel.id, input.inboxId),
            eq(inboxModel.workspaceId, input.workspaceId),
          ),
        )
      await tx
        .update(table)
        .set({ name: input.name })
        .where(
          and(
            eq(table.inboxId, input.inboxId),
            eq(table.workspaceId, input.workspaceId),
          ),
        )
    })
  },

  /** One inbox's trigger-maintained contact total; 0 before its first contact. */
  async findContactCount(
    inboxId: string,
    tx: DatabaseClient = db,
  ): Promise<number> {
    const [row] = await tx
      .select({ totalContacts: inboxContactStatsModel.totalContacts })
      .from(inboxContactStatsModel)
      .where(eq(inboxContactStatsModel.inboxId, inboxId))
      .limit(1)
    return row?.totalContacts ?? 0
  },

  /**
   * The contact total of each of the workspace's inboxes, read from the
   * trigger-maintained `InboxContactStat` row (not a live `COUNT`). An inbox
   * with no stat row yet has no contact and is left out.
   */
  async listContactCountsByWorkspace(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<InboxContactCountRow[]> {
    return await tx
      .select({
        inboxId: inboxContactStatsModel.inboxId,
        totalContacts: inboxContactStatsModel.totalContacts,
      })
      .from(inboxContactStatsModel)
      .innerJoin(inboxModel, eq(inboxModel.id, inboxContactStatsModel.inboxId))
      .where(eq(inboxModel.workspaceId, workspaceId))
  },

  async listAnalyticsOptionsByWorkspace(input: {
    workspaceId: string
    tx?: DatabaseClient
  }): Promise<InboxAnalyticsOption[]> {
    const { tx = db } = input
    return await tx.query.inboxModel.findMany({
      columns: { id: true, name: true, channel: true },
      where: {
        workspaceId: input.workspaceId,
        status: inboxStatuses.enum.connected,
      },
      orderBy: { name: "asc" },
    })
  },

  /**
   * Marks the inbox as having seen conversation-routing traffic. Throttled in
   * SQL (idempotent): a write happens only when the stored value is missing or
   * older than `THREAD_CONTROL_SEEN_REFRESH_MS`, bounding this to about one
   * write per inbox per day. Returns whether a row was written.
   */
  async touchThreadControlSeen(
    input: { workspaceId: string; inboxId: string; seenAt: Date },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const staleBefore = new Date(
      input.seenAt.getTime() - THREAD_CONTROL_SEEN_REFRESH_MS,
    )
    const rows = await tx
      .update(inboxModel)
      .set({ threadControlSeenAt: input.seenAt })
      .where(
        and(
          eq(inboxModel.id, input.inboxId),
          eq(inboxModel.workspaceId, input.workspaceId),
          or(
            isNull(inboxModel.threadControlSeenAt),
            lt(inboxModel.threadControlSeenAt, staleBefore),
          ),
        ),
      )
      .returning({ id: inboxModel.id })

    return rows.length > 0
  },

  /**
   * Inbox rows `tenantService.suspend()` paused directly — the pre-backfill
   * fallback in `workspaceLifecycleService.disconnectWorkspaceInbox` writes
   * `Inbox.status = "disconnected"`/`disconnectReason = "tenant_suspended"`
   * straight onto the row when no `Connection` exists yet to route the pause
   * through the engine (the `Inbox` model has no distinct `paused` status).
   * Those rows are invisible to `connectionRepository.listPausedByOwner`, so
   * `tenantService.reactivate` sweeps this list too. Temporary: remove
   * alongside the matching fallback in `tenantService.reactivate` once the
   * `Connection` backfill's `--verify` is 0.
   */
  async listTenantSuspendedWithoutConnectionByOwner(
    input: { ownerId: string; tenantId?: string },
    tx: DatabaseClient = db,
  ): Promise<InboxModel[]> {
    const rows = await tx
      .select({ inbox: inboxModel })
      .from(inboxModel)
      .innerJoin(workspaceModel, eq(inboxModel.workspaceId, workspaceModel.id))
      .leftJoin(connectionModel, eq(connectionModel.inboxId, inboxModel.id))
      .where(
        and(
          eq(workspaceModel.ownerId, input.ownerId),
          input.tenantId
            ? eq(workspaceModel.tenantId, input.tenantId)
            : undefined,
          eq(inboxModel.status, "disconnected"),
          eq(inboxModel.disconnectReason, "tenant_suspended"),
          isNull(connectionModel.id),
        ),
      )
    return rows.map((row) => row.inbox)
  },

  /**
   * Mirrors a `Connection` status transition onto `Inbox.status` (and, when
   * going inactive, `disconnectedAt`/`disconnectReason`) — the single write
   * path `ConnectionStateService.mirrorInboxStatus` funnels through instead
   * of touching `inboxModel` itself, so callers decide the exact column
   * values (e.g. omitting `disconnectedAt`/`disconnectReason` to preserve
   * them on a no-op re-assertion) and this just applies them.
   */
  async updateConnectionMirror(
    input: {
      inboxId: string
      workspaceId: string
      values: Partial<
        Pick<
          typeof inboxModel.$inferInsert,
          "status" | "disconnectedAt" | "disconnectReason"
        >
      >
    },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(inboxModel)
      .set(input.values)
      .where(
        and(
          eq(inboxModel.id, input.inboxId),
          eq(inboxModel.workspaceId, input.workspaceId),
        ),
      )
  },
}
