import type { EncryptedData } from "@chatbotx.io/encryption"
import {
  and,
  asc,
  count,
  type DatabaseClient,
  db,
  eq,
  lte,
  notInArray,
  or,
  sql,
} from "../../client"
import type { FacebookPageHelperAccountStatus } from "../../partials/facebook-page-helper-account"
import {
  facebookPageHelperAccountModel,
  integrationMessengerModel,
} from "../../schema"
import type { FacebookPageHelperAccountModel } from "../../types"

/** The page-level switches stored on `IntegrationMessenger`. */
export type FacebookPageHelperSettings = {
  commentHelperEnabled: boolean
  commentHelperForInboxReplies: boolean
  commentHelperFallbackToMainToken: boolean
}

export type FacebookHelperPage = FacebookPageHelperSettings & {
  integrationId: string
  inboxId: string
  workspaceId: string
  pageId: string
  /** The Facebook user who connected the page (the admin account), if known. */
  adminFacebookUserId: string | null
}

/**
 * Built on call, not at import: a module-level `sql` would run while tests
 * that mock `@chatbotx.io/database/client` import the repositories barrel.
 */
const pageColumns = () => ({
  integrationId: integrationMessengerModel.id,
  inboxId: integrationMessengerModel.inboxId,
  workspaceId: integrationMessengerModel.workspaceId,
  pageId: integrationMessengerModel.pageId,
  adminFacebookUserId: sql<
    string | null
  >`${integrationMessengerModel.userInfo}->>'userId'`,
  commentHelperEnabled: integrationMessengerModel.commentHelperEnabled,
  commentHelperForInboxReplies:
    integrationMessengerModel.commentHelperForInboxReplies,
  commentHelperFallbackToMainToken:
    integrationMessengerModel.commentHelperFallbackToMainToken,
})

export const facebookPageHelperAccountRepository = {
  /** A Messenger page (channel) of this workspace, by its integration id. */
  async findPage(
    input: { workspaceId: string; integrationId: string },
    tx: DatabaseClient = db,
  ): Promise<FacebookHelperPage | null> {
    const [row] = await tx
      .select(pageColumns())
      .from(integrationMessengerModel)
      .where(
        and(
          eq(integrationMessengerModel.id, input.integrationId),
          eq(integrationMessengerModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /** The Messenger page behind an inbox of this workspace, for a send. */
  async findPageByInbox(
    input: { workspaceId: string; inboxId: string },
    tx: DatabaseClient = db,
  ): Promise<FacebookHelperPage | null> {
    const [row] = await tx
      .select(pageColumns())
      .from(integrationMessengerModel)
      .where(
        and(
          eq(integrationMessengerModel.inboxId, input.inboxId),
          eq(integrationMessengerModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
    return row ?? null
  },

  /**
   * Same as `findPage` but row-locks the page until the transaction ends, so
   * two concurrent connects cannot both pass the per-page limit check.
   */
  async lockPage(
    input: { workspaceId: string; integrationId: string },
    tx: DatabaseClient,
  ): Promise<FacebookHelperPage | null> {
    const [row] = await tx
      .select(pageColumns())
      .from(integrationMessengerModel)
      .where(
        and(
          eq(integrationMessengerModel.id, input.integrationId),
          eq(integrationMessengerModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
      .for("update")
    return row ?? null
  },

  /** `lockPage` for the page behind an inbox (the invite flow knows the inbox). */
  async lockPageByInbox(
    input: { workspaceId: string; inboxId: string },
    tx: DatabaseClient,
  ): Promise<FacebookHelperPage | null> {
    const [row] = await tx
      .select(pageColumns())
      .from(integrationMessengerModel)
      .where(
        and(
          eq(integrationMessengerModel.inboxId, input.inboxId),
          eq(integrationMessengerModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
      .for("update")
    return row ?? null
  },

  async updateSettings(
    input: {
      workspaceId: string
      integrationId: string
      patch: Partial<FacebookPageHelperSettings>
    },
    tx: DatabaseClient = db,
  ): Promise<FacebookHelperPage | null> {
    const [row] = await tx
      .update(integrationMessengerModel)
      .set(input.patch)
      .where(
        and(
          eq(integrationMessengerModel.id, input.integrationId),
          eq(integrationMessengerModel.workspaceId, input.workspaceId),
        ),
      )
      .returning(pageColumns())
    return row ?? null
  },

  async listByInbox(
    input: { workspaceId: string; inboxId: string },
    tx: DatabaseClient = db,
  ): Promise<FacebookPageHelperAccountModel[]> {
    return await tx
      .select()
      .from(facebookPageHelperAccountModel)
      .where(
        and(
          eq(facebookPageHelperAccountModel.inboxId, input.inboxId),
          eq(facebookPageHelperAccountModel.workspaceId, input.workspaceId),
        ),
      )
      .orderBy(asc(facebookPageHelperAccountModel.id))
  },

  async findByFacebookUser(
    input: { inboxId: string; facebookUserId: string },
    tx: DatabaseClient = db,
  ): Promise<FacebookPageHelperAccountModel | null> {
    const [row] = await tx
      .select()
      .from(facebookPageHelperAccountModel)
      .where(
        and(
          eq(facebookPageHelperAccountModel.inboxId, input.inboxId),
          eq(
            facebookPageHelperAccountModel.facebookUserId,
            input.facebookUserId,
          ),
        ),
      )
      .limit(1)
    return row ?? null
  },

  async countByInbox(inboxId: string, tx: DatabaseClient = db) {
    const [row] = await tx
      .select({ total: count() })
      .from(facebookPageHelperAccountModel)
      .where(eq(facebookPageHelperAccountModel.inboxId, inboxId))
    return row?.total ?? 0
  },

  /**
   * Adds a helper account, or refreshes the token of the one this Facebook user
   * already has on the page (a reconnect) and makes it usable again.
   */
  async upsert(
    input: {
      id: string
      workspaceId: string
      inboxId: string
      pageId: string
      facebookUserId: string
      facebookUserName: string
      auth: EncryptedData
      tokenExpiresAt: Date | null
    },
    tx: DatabaseClient = db,
  ): Promise<FacebookPageHelperAccountModel> {
    const [row] = await tx
      .insert(facebookPageHelperAccountModel)
      .values({ ...input, status: "active", useCount: 0 })
      .onConflictDoUpdate({
        target: [
          facebookPageHelperAccountModel.inboxId,
          facebookPageHelperAccountModel.facebookUserId,
        ],
        set: {
          facebookUserName: input.facebookUserName,
          auth: input.auth,
          tokenExpiresAt: input.tokenExpiresAt,
          status: "active",
          cooldownUntil: null,
          lastError: null,
          updatedAt: new Date(),
        },
      })
      .returning()
    if (!row) {
      throw new Error("Failed to store FacebookPageHelperAccount")
    }
    return row
  },

  async delete(
    input: { workspaceId: string; inboxId: string; id: string },
    tx: DatabaseClient = db,
  ): Promise<FacebookPageHelperAccountModel | null> {
    const [row] = await tx
      .delete(facebookPageHelperAccountModel)
      .where(
        and(
          eq(facebookPageHelperAccountModel.id, input.id),
          eq(facebookPageHelperAccountModel.inboxId, input.inboxId),
          eq(facebookPageHelperAccountModel.workspaceId, input.workspaceId),
        ),
      )
      .returning()
    return row ?? null
  },

  /**
   * Picks the usable helper account used longest ago and stamps it as used, in
   * one statement: `FOR UPDATE SKIP LOCKED` keeps two workers from taking the
   * same row at the same instant, so sends spread across the accounts.
   * A `cooling` account whose rest is over is picked (and made `active`) too.
   */
  async pickNext(
    input: { inboxId: string; now: Date; excludeIds: string[] },
    tx: DatabaseClient = db,
  ): Promise<FacebookPageHelperAccountModel | null> {
    const table = facebookPageHelperAccountModel
    const usable = or(
      eq(table.status, "active"),
      and(eq(table.status, "cooling"), lte(table.cooldownUntil, input.now)),
    )
    const candidate = tx
      .select({ id: table.id })
      .from(table)
      .where(
        and(
          eq(table.inboxId, input.inboxId),
          usable,
          input.excludeIds.length > 0
            ? notInArray(table.id, input.excludeIds)
            : undefined,
        ),
      )
      .orderBy(sql`${table.lastUsedAt} ASC NULLS FIRST`, asc(table.id))
      .limit(1)
      .for("update", { skipLocked: true })

    const [row] = await tx
      .update(table)
      .set({
        status: "active",
        cooldownUntil: null,
        lastUsedAt: input.now,
        useCount: sql`${table.useCount} + 1`,
      })
      .where(eq(table.id, sql`(${candidate})`))
      .returning()
    return row ?? null
  },

  async markFailure(
    input: {
      id: string
      status: Exclude<FacebookPageHelperAccountStatus, "active">
      cooldownUntil: Date | null
      lastError: string
    },
    tx: DatabaseClient = db,
  ): Promise<void> {
    await tx
      .update(facebookPageHelperAccountModel)
      .set({
        status: input.status,
        cooldownUntil: input.cooldownUntil,
        lastError: input.lastError,
      })
      .where(eq(facebookPageHelperAccountModel.id, input.id))
  },
}
