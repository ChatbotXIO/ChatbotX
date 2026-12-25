import {
  and,
  type DatabaseClient,
  db,
  eq,
  inArray,
  ne,
  or,
  sql,
} from "../../client"
import type {
  MessagingAdChannel,
  MessagingAdCreateState,
  MessagingAdOperationInput,
  MessagingAdPublishState,
  PartnershipAdInput,
} from "../../partials/messaging-ad"
import { messagingAdOperationModel } from "../../schema"
import type { MessagingAdOperationModel } from "../../types"

type WorkspaceOperationRef = {
  id: string
  workspaceId: string
}

const workspaceOperationFilter = (input: WorkspaceOperationRef) =>
  and(
    eq(messagingAdOperationModel.id, input.id),
    eq(messagingAdOperationModel.workspaceId, input.workspaceId),
  )

/** How long an unfinished create may go without a write before another call resumes it; Meta calls take seconds. */
export const CREATE_STEP_LEASE_MS = 10 * 60 * 1000

type CreateMessagingAdOperationInput = {
  id: string
  workspaceId: string
  channel: MessagingAdChannel
  integrationWhatsappId?: string | null
  integrationMessengerId?: string | null
  integrationInstagramId?: string | null
  adAccountId: string
  name: string
  input: MessagingAdOperationInput
  createdBy?: string | null
}

type CreatePartnershipAdOperationInput = Pick<
  CreateMessagingAdOperationInput,
  "id" | "workspaceId" | "adAccountId" | "name" | "createdBy"
> & {
  idempotencyKey?: string
  integrationInstagramId: string
  partnershipInput: PartnershipAdInput
}

type UpdateCreateProgressInput = WorkspaceOperationRef & {
  createState: MessagingAdCreateState
  metaCampaignId?: string
  metaAdSetId?: string
  metaAdCreativeId?: string
  metaAdId?: string
  lastError?: string | null
}

type UpdatePublishStateInput = WorkspaceOperationRef & {
  publishState: MessagingAdPublishState
  lastError?: string | null
}

export const messagingAdOperationRepository = {
  /**
   * Inserts the operation record BEFORE the first Graph POST — the `id`
   * passed in is the operationId the caller already generated and will embed
   * into every created Meta object's name (`buildCorrelationName`).
   */
  async create(
    input: CreateMessagingAdOperationInput,
    tx: DatabaseClient = db,
  ): Promise<MessagingAdOperationModel> {
    const [row] = await tx
      .insert(messagingAdOperationModel)
      .values({
        id: input.id,
        workspaceId: input.workspaceId,
        channel: input.channel,
        integrationWhatsappId: input.integrationWhatsappId ?? null,
        integrationMessengerId: input.integrationMessengerId ?? null,
        integrationInstagramId: input.integrationInstagramId ?? null,
        adAccountId: input.adAccountId,
        name: input.name,
        input: input.input,
        createdBy: input.createdBy ?? null,
      })
      .returning()
    if (!row) {
      throw new Error("Failed to create MessagingAdOperation")
    }
    return row
  },

  /**
   * Same as `create`, for a creator partnership ad: always an Instagram
   * operation carrying `partnershipInput` instead of `input`. With an
   * `idempotencyKey`, a create whose key the workspace already used writes
   * nothing and answers the row that key names (`isNew: false`).
   */
  async createPartnership(
    input: CreatePartnershipAdOperationInput,
    tx: DatabaseClient = db,
  ): Promise<{ operation: MessagingAdOperationModel; isNew: boolean }> {
    const [row] = await tx
      .insert(messagingAdOperationModel)
      .values({
        id: input.id,
        workspaceId: input.workspaceId,
        kind: "partnership",
        channel: "instagram",
        integrationInstagramId: input.integrationInstagramId,
        adAccountId: input.adAccountId,
        name: input.name,
        partnershipInput: input.partnershipInput,
        idempotencyKey: input.idempotencyKey ?? null,
        createdBy: input.createdBy ?? null,
      })
      .onConflictDoNothing({
        target: [
          messagingAdOperationModel.workspaceId,
          messagingAdOperationModel.idempotencyKey,
        ],
        where: sql`${messagingAdOperationModel.idempotencyKey} IS NOT NULL`,
      })
      .returning()
    if (row) {
      return { operation: row, isNew: true }
    }
    const existing = input.idempotencyKey
      ? await messagingAdOperationRepository.findByIdempotencyKey(
          {
            workspaceId: input.workspaceId,
            idempotencyKey: input.idempotencyKey,
          },
          tx,
        )
      : null
    if (!existing) {
      throw new Error("Failed to create MessagingAdOperation")
    }
    return { operation: existing, isNew: false }
  },

  /**
   * Frees a deleted operation's idempotency key, so the same draft can create
   * a new ad instead of resuming one whose Meta objects are deleted. Only a
   * deleted or deleting row is touched.
   */
  async releaseDeletedIdempotencyKey(
    input: WorkspaceOperationRef,
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(messagingAdOperationModel)
      .set({ idempotencyKey: null })
      .where(
        and(
          workspaceOperationFilter(input),
          inArray(messagingAdOperationModel.publishState, [
            "deleting",
            "deleted",
          ]),
        ),
      )
  },

  /** The operation a workspace created with this idempotency key, if any. */
  async findByIdempotencyKey(
    input: { workspaceId: string; idempotencyKey: string },
    tx: DatabaseClient = db,
  ): Promise<MessagingAdOperationModel | null> {
    const [row] = await tx
      .select()
      .from(messagingAdOperationModel)
      .where(
        and(
          eq(messagingAdOperationModel.workspaceId, input.workspaceId),
          eq(messagingAdOperationModel.idempotencyKey, input.idempotencyKey),
        ),
      )
      .limit(1)
    return row ?? null
  },

  async findByIdForWorkspace(
    input: WorkspaceOperationRef,
    tx: DatabaseClient = db,
  ): Promise<MessagingAdOperationModel | null> {
    const [row] = await tx
      .select()
      .from(messagingAdOperationModel)
      .where(workspaceOperationFilter(input))
      .limit(1)
    return row ?? null
  },

  /**
   * Lists a workspace's operations, optionally scoped to ONE channel +
   * integration so each integration's Ads tab shows only its own ads (never
   * other channels'/pages' operations in the same workspace).
   */
  listByWorkspaceId(
    input: {
      workspaceId: string
      channel?: MessagingAdChannel
      integrationWhatsappId?: string | null
      integrationMessengerId?: string | null
      integrationInstagramId?: string | null
    },
    tx: DatabaseClient = db,
  ): Promise<MessagingAdOperationModel[]> {
    return tx.query.messagingAdOperationModel.findMany({
      where: {
        workspaceId: input.workspaceId,
        // A deleted ad is kept (history, idempotency key) but no longer listed.
        publishState: { ne: "deleted" },
        ...(input.channel ? { channel: input.channel } : {}),
        ...(input.integrationWhatsappId
          ? { integrationWhatsappId: input.integrationWhatsappId }
          : {}),
        ...(input.integrationMessengerId
          ? { integrationMessengerId: input.integrationMessengerId }
          : {}),
        ...(input.integrationInstagramId
          ? { integrationInstagramId: input.integrationInstagramId }
          : {}),
      },
      orderBy: { createdAt: "desc" },
    })
  },

  /**
   * Atomically claims an operation whose create must be resumed, so two
   * concurrent resumes of the SAME operation can't both pass the
   * reconcile-then-create check and duplicate the Meta object tree. Claimable:
   * a `failed` row, or a not-yet-finished one whose last write is older than
   * `CREATE_STEP_LEASE_MS` (its process died mid-steps; every step write moves
   * `updatedAt`, and the claim itself does too, so it is also the lease).
   * Returns the claimed row, or `null` when another call holds it, it is still
   * progressing, or it is finished.
   */
  async claimForRetry(
    input: WorkspaceOperationRef,
    tx: DatabaseClient = db,
  ): Promise<MessagingAdOperationModel | null> {
    const [row] = await tx
      .update(messagingAdOperationModel)
      .set({ createState: "pending", lastError: null })
      .where(
        and(
          workspaceOperationFilter(input),
          or(
            eq(messagingAdOperationModel.createState, "failed"),
            and(
              ne(messagingAdOperationModel.createState, "adCreated"),
              sql`${messagingAdOperationModel.updatedAt} < CURRENT_TIMESTAMP - ${CREATE_STEP_LEASE_MS} * interval '1 millisecond'`,
            ),
          ),
        ),
      )
      .returning()
    return row ?? null
  },

  /**
   * Persists a completed create step incrementally — the reconcile/retry
   * loop calls this after EVERY successful campaign/adSet/creative/ad
   * create, never batching multiple steps into one write.
   */
  async updateCreateProgress(
    input: UpdateCreateProgressInput,
    tx: DatabaseClient = db,
  ): Promise<MessagingAdOperationModel | null> {
    const [row] = await tx
      .update(messagingAdOperationModel)
      .set({
        createState: input.createState,
        ...(input.metaCampaignId
          ? { metaCampaignId: input.metaCampaignId }
          : {}),
        ...(input.metaAdSetId ? { metaAdSetId: input.metaAdSetId } : {}),
        ...(input.metaAdCreativeId
          ? { metaAdCreativeId: input.metaAdCreativeId }
          : {}),
        ...(input.metaAdId ? { metaAdId: input.metaAdId } : {}),
        lastError: input.lastError ?? null,
      })
      .where(workspaceOperationFilter(input))
      .returning()
    return row ?? null
  },

  async updatePublishState(
    input: UpdatePublishStateInput,
    tx: DatabaseClient = db,
  ): Promise<MessagingAdOperationModel | null> {
    const [row] = await tx
      .update(messagingAdOperationModel)
      .set({
        publishState: input.publishState,
        lastError: input.lastError ?? null,
      })
      .where(workspaceOperationFilter(input))
      .returning()
    return row ?? null
  },

  async setCleanupError(
    input: WorkspaceOperationRef & { cleanupError: string | null },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(messagingAdOperationModel)
      .set({ cleanupError: input.cleanupError })
      .where(workspaceOperationFilter(input))
  },
}
