import { and, type DatabaseClient, db, eq } from "../../client"
import type {
  ExternalAgentConnectorErrorCode,
  ExternalAgentConnectorStatus,
  ExternalAgentDataScope,
  ExternalAgentProvider,
} from "../../partials/external-agent"
import type { TokenHash } from "../../partials/workspace-api-token"
import { externalAgentConnectorModel } from "../../schema"
import type { ExternalAgentConnectorModel } from "../../types"

type InsertPendingExternalAgentConnectorInput = {
  workspaceId: string
  inboxId: string
  provider: ExternalAgentProvider
  dataScopes: ExternalAgentDataScope[]
  tokenHash: TokenHash
  tokenPrefix: string
}

/** Fields a transition may change; omitted (`undefined`) keys keep their value. */
type ExternalAgentConnectorPatch = {
  status: ExternalAgentConnectorStatus
  attemptRevision?: number
  tokenHash?: TokenHash
  tokenPrefix?: string
  externalConnectorId?: string | null
  connectedAt?: Date | null
  lastVerifiedAt?: Date | null
  lastFailedAt?: Date | null
  lastErrorCode?: ExternalAgentConnectorErrorCode | null
}

/** The row version a transition is compared against (CAS). */
type ExternalAgentConnectorVersion = {
  id: string
  status: ExternalAgentConnectorStatus
  attemptRevision: number
}

type TransitionExternalAgentConnectorInput = {
  from: ExternalAgentConnectorVersion
  patch: ExternalAgentConnectorPatch
}

export const externalAgentConnectorRepository = {
  async insertPending(
    input: InsertPendingExternalAgentConnectorInput,
    tx: DatabaseClient = db,
  ): Promise<ExternalAgentConnectorModel> {
    const [row] = await tx
      .insert(externalAgentConnectorModel)
      .values({
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
        provider: input.provider,
        dataScopes: input.dataScopes,
        tokenHash: input.tokenHash,
        tokenPrefix: input.tokenPrefix,
        status: "pending",
        attemptRevision: 0,
      })
      .returning()
    return row
  },

  async findById(
    id: string,
    tx: DatabaseClient = db,
  ): Promise<ExternalAgentConnectorModel | null> {
    const row = await tx.query.externalAgentConnectorModel.findFirst({
      where: { id },
    })
    return row ?? null
  },

  async findByInbox(
    input: {
      workspaceId: string
      inboxId: string
      provider: ExternalAgentProvider
    },
    tx: DatabaseClient = db,
  ): Promise<ExternalAgentConnectorModel | null> {
    const row = await tx.query.externalAgentConnectorModel.findFirst({
      where: {
        workspaceId: input.workspaceId,
        inboxId: input.inboxId,
        provider: input.provider,
      },
    })
    return row ?? null
  },

  /**
   * The only token lookup: a non-`active` connector never authenticates, and
   * neither does one whose inbox is no longer connected (a workspace-level
   * connector has no inbox). One query, so the inbox check costs no round trip.
   */
  async findActiveByTokenHash(
    tokenHash: TokenHash,
    tx: DatabaseClient = db,
  ): Promise<ExternalAgentConnectorModel | null> {
    const row = await tx.query.externalAgentConnectorModel.findFirst({
      where: {
        tokenHash,
        status: "active",
        OR: [{ inboxId: { isNull: true } }, { inbox: { status: "connected" } }],
      },
    })
    return row ?? null
  },

  /**
   * Compare-and-set: applies `patch` only while the row is still at
   * `from.status` / `from.attemptRevision`. Returns the updated row, or `null`
   * for the loser of a race (or a deleted row).
   */
  async transition(
    input: TransitionExternalAgentConnectorInput,
    tx: DatabaseClient = db,
  ): Promise<ExternalAgentConnectorModel | null> {
    const [row] = await tx
      .update(externalAgentConnectorModel)
      .set(input.patch)
      .where(
        and(
          eq(externalAgentConnectorModel.id, input.from.id),
          eq(externalAgentConnectorModel.status, input.from.status),
          eq(
            externalAgentConnectorModel.attemptRevision,
            input.from.attemptRevision,
          ),
        ),
      )
      .returning()
    return row ?? null
  },

  /** Deletes the row only at the expected version; `false` when it moved on. */
  async deleteAtVersion(
    from: ExternalAgentConnectorVersion,
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const rows = await tx
      .delete(externalAgentConnectorModel)
      .where(
        and(
          eq(externalAgentConnectorModel.id, from.id),
          eq(externalAgentConnectorModel.status, from.status),
          eq(externalAgentConnectorModel.attemptRevision, from.attemptRevision),
        ),
      )
      .returning({ id: externalAgentConnectorModel.id })
    return rows.length > 0
  },

  /** Removes every connector of an inbox (its channel is gone), whatever their state. */
  async deleteByInbox(inboxId: string, tx: DatabaseClient = db): Promise<void> {
    await tx
      .delete(externalAgentConnectorModel)
      .where(eq(externalAgentConnectorModel.inboxId, inboxId))
  },
}
