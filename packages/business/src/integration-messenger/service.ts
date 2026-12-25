import { accessTokenMatches } from "@chatbotx.io/database/auth-cas"
import {
  and,
  type DatabaseClient,
  db,
  eq,
  findOrFail,
  inArray,
  sql,
} from "@chatbotx.io/database/client"
import {
  channelTypes,
  type IntegrationUserInfo,
  type MessengerPersistentMenu,
  messengerLoginTypes,
} from "@chatbotx.io/database/partials"
import {
  connectionRepository,
  integrationMessengerRepository,
} from "@chatbotx.io/database/repositories"
import {
  integrationMessengerModel,
  tagChannelModel,
} from "@chatbotx.io/database/schema"
import type { IntegrationMessengerModel } from "@chatbotx.io/database/types"
import type { AuthValue } from "@chatbotx.io/sdk"
import { BaseService } from "../base.service"
import { recordRefreshedAuth } from "../connection/record-refreshed-auth"
import { isActiveConnectionStatus } from "../connection/state"
import {
  connectionStateService,
  createPendingRelease,
} from "../connection/state-service"
import {
  ChatbotXException,
  connectionManualTokenUpdateRequiredException,
  notFoundException,
} from "../errors"
import { flowService } from "../flow/service"
import { logger } from "../logger"
import { platformCredentialService } from "../platform-credential/service"
import { assertReferencable } from "../template/installed-resource.service"
import { withTemplateLockedTransaction } from "../template/template-resource-locks"
import { referencedParentsOf } from "../template/uninstall-references"
import { isWorkspaceAdminMember } from "../workspace-member/predicates"
import { workspaceMemberService } from "../workspace-member/service"
import {
  findSystemUserReplaceBlocker,
  readMessengerAuthIdentity,
  type SystemUserReplaceConflictReason,
} from "./system-user-auth"

export {
  type SystemUserReplaceConflictReason,
  systemUserReplaceConflictReasons,
} from "./system-user-auth"

/** Thrown inside the replacement transaction so it rolls back; `replaceSystemUserAuth` turns it into a result. */
class SystemUserReplaceConflict extends Error {
  readonly reason: SystemUserReplaceConflictReason

  constructor(reason: SystemUserReplaceConflictReason) {
    super(`System User token replacement conflict: ${reason}`)
    this.reason = reason
  }
}

type ReplaceSystemUserAuthInput = {
  id: string
  workspaceId: string
  /** The Page's new auth: the matched app's credentials, the Page token, `loginType: "systemUser"` and `systemUserId`. */
  auth: AuthValue
  pageName: string
  /** The access token the caller read before its remote calls; the row must still hold it when the lock is held, so an unrelated edit of the row is no conflict. */
  expectedAccessToken: string
  /** The owner's own-app credential the auth was made with; locked so the app and secret cannot change under the write, and its secret is what gets stored. `null` when the app is the platform's or a reseller's. */
  ownAppCredentialId: string | null
  /** Runs in the same transaction right after the auth write (the caller records the Page's granted permissions here). */
  inTransaction: (tx: DatabaseClient) => Promise<void>
}

export type ReplaceSystemUserAuthResult =
  | { replaced: true }
  | { replaced: false; reason: SystemUserReplaceConflictReason }

class MessengerIntegrationService extends BaseService {
  findByInboxId(inboxId: string) {
    return findOrFail({ table: integrationMessengerModel, where: { inboxId } })
  }

  findByInboxIdForWorkspace(props: { inboxId: string; workspaceId: string }) {
    return findOrFail({
      table: integrationMessengerModel,
      where: { inboxId: props.inboxId, workspaceId: props.workspaceId },
    })
  }

  findByIdForWorkspace(props: { id: string; workspaceId: string }) {
    return db.query.integrationMessengerModel.findFirst({
      where: { id: props.id, workspaceId: props.workspaceId },
    })
  }

  /** Channel id of each of this workspace's Pages among `pageIds` (`pageId` → integration id), in one query. */
  async findIdsByPageIds(props: {
    workspaceId: string
    pageIds: string[]
  }): Promise<Map<string, string>> {
    const rows = await integrationMessengerRepository.listIdsByPageIds(props)
    return new Map(rows.map((row) => [row.pageId, row.id]))
  }

  findByPageId(props: { workspaceId: string; pageId: string }) {
    return db.query.integrationMessengerModel.findFirst({
      where: { workspaceId: props.workspaceId, pageId: props.pageId },
    })
  }

  /**
   * Replace the stored OAuth credentials after an OAuth reconnect. Scoped by
   * workspace so a forged integration id can never touch another tenant's row.
   */
  async updateAuth(props: {
    id: string
    workspaceId: string
    auth: Record<string, unknown>
    name?: string
    userInfo?: IntegrationUserInfo
    /**
     * Stamps the row with this time instead of now: a reconnect fan-out writes
     * the authorization generation, so a newer reconnect is never mistaken for
     * an older one that happened to write later.
     */
    updatedAt?: Date
    /**
     * Compare-and-set for the refresh cron: write only while the stored access
     * token is still this one. Returns `false` when a reconnect got there first.
     */
    expectedAccessToken?: string
    /** Drops the stored personal-login profile (a conversion to System User). */
    clearUserInfo?: boolean
    /**
     * The write comes from a Facebook login: refused, atomically with the
     * write, when the row holds a pasted System User token (only pasting a new
     * one replaces it). Throws `connectionManualTokenUpdateRequired`.
     */
    oauthOnly?: boolean
    tx?: DatabaseClient
  }): Promise<boolean> {
    const client = props.tx ?? db
    const [row] = await client
      .update(integrationMessengerModel)
      .set({
        auth: props.auth,
        tokenRefreshError: null,
        ...(props.updatedAt ? { updatedAt: props.updatedAt } : {}),
        ...(props.name ? { name: props.name } : {}),
        ...(props.userInfo ? { userInfo: props.userInfo } : {}),
        ...(props.clearUserInfo ? { userInfo: null } : {}),
      })
      .where(
        and(
          eq(integrationMessengerModel.id, props.id),
          eq(integrationMessengerModel.workspaceId, props.workspaceId),
          props.expectedAccessToken
            ? accessTokenMatches(
                integrationMessengerModel.auth,
                props.expectedAccessToken,
              )
            : undefined,
          props.oauthOnly
            ? integrationMessengerRepository.autoRefreshableFilter()
            : undefined,
        ),
      )
      .returning({ pageId: integrationMessengerModel.pageId })
    if (!row) {
      if (
        props.oauthOnly &&
        (await integrationMessengerRepository.isSystemUserRow(props, client))
      ) {
        throw connectionManualTokenUpdateRequiredException()
      }
      if (props.expectedAccessToken) {
        return false
      }
      throw notFoundException("Messenger integration not found")
    }
    await recordRefreshedAuth({
      workspaceId: props.workspaceId,
      provider: "messenger",
      sourceId: row.pageId,
      auth: props.auth as AuthValue,
      tx: props.tx,
    })
    return true
  }

  /** A Page's ids and its `Connection` row, read before the transaction that locks them. */
  private async findPageConnection(props: { id: string; workspaceId: string }) {
    const target = await db.query.integrationMessengerModel.findFirst({
      where: { id: props.id, workspaceId: props.workspaceId },
      columns: { pageId: true, inboxId: true },
    })
    if (!target) {
      return
    }
    const connection = await connectionRepository.findByProviderSourceId({
      workspaceId: props.workspaceId,
      provider: "messenger",
      sourceId: target.pageId,
    })
    return { target, connection }
  }

  /** Locks the Page's `Connection` row first, the order every writer uses (the Page row follows). */
  private async lockConnection(
    connection: { id: string } | undefined,
    tx: DatabaseClient,
  ) {
    return connection
      ? await connectionRepository.findByIdForUpdateById(
          { id: connection.id },
          tx,
        )
      : undefined
  }

  /**
   * Writes the result of a token refresh: compare-and-set against the token the
   * refresh started from, and never over a pasted System User token. `false`
   * when the Page was re-connected or converted meanwhile (nothing refreshed).
   */
  async saveRefreshedAuth(props: {
    id: string
    workspaceId: string
    auth: Record<string, unknown>
    expectedAccessToken: string | undefined
  }): Promise<boolean> {
    const page = await this.findPageConnection(props)
    if (!page) {
      return false
    }
    // Connection first, then the Page row; the health projection `updateAuth`
    // records runs in the same transaction, only when the write applied, so it
    // can never restore a state a newer write (a conversion) changed.
    return await db.transaction(async (tx) => {
      await this.lockConnection(page.connection, tx)
      try {
        return await this.updateAuth({ ...props, oauthOnly: true, tx })
      } catch (err) {
        if (
          err instanceof ChatbotXException &&
          err.code === "connectionManualTokenUpdateRequired"
        ) {
          return false
        }
        throw err
      }
    })
  }

  /**
   * Replaces a Page's auth with a pasted System User's Page token, through the
   * same reconnect transition an OAuth reconnect uses, so a `needs_reauth`,
   * `degraded` or `paused` Page recovers with its quota checked. Inside one
   * transaction it locks the row, re-reads it and refuses (returns the reason)
   * when anything the caller relied on moved: the row is gone or was written
   * since, its app or System User differs, or the own-app credential no longer
   * holds this app. It never sets `tokens.expiresAt`; a conversion from
   * Facebook Login also drops the stored personal profile.
   */
  async replaceSystemUserAuth(
    input: ReplaceSystemUserAuthInput,
  ): Promise<ReplaceSystemUserAuthResult> {
    const target = await this.findByIdForWorkspace({
      id: input.id,
      workspaceId: input.workspaceId,
    })
    if (!target) {
      return { replaced: false, reason: "gone" }
    }
    let ownApp: { clientSecret: string } | undefined
    try {
      await connectionStateService.commitReconnect({
        inboxId: target.inboxId,
        workspaceId: input.workspaceId,
        auth: input.auth,
        // Credential, then Connection (`commitReconnect`), then the Page row:
        // the order `saveOwnerApp`, the auth write guard and a disconnect use.
        lockFirst: async (tx) => {
          ownApp = await this.lockOwnApp(input, tx)
        },
        writeAuth: async (tx) => {
          const { auth, isConversion } = await this.lockForSystemUserReplace(
            input,
            ownApp,
            tx,
          )
          await this.updateAuth({
            id: input.id,
            workspaceId: input.workspaceId,
            auth,
            name: input.pageName,
            clearUserInfo: isConversion,
            tx,
          })
          await input.inTransaction(tx)
        },
      })
    } catch (err) {
      if (err instanceof SystemUserReplaceConflict) {
        return { replaced: false, reason: err.reason }
      }
      throw err
    }
    return { replaced: true }
  }

  /** Locks the own-app credential shared, first of the three locks; its current secret is what the auth gets. */
  private async lockOwnApp(
    input: ReplaceSystemUserAuthInput,
    tx: DatabaseClient,
  ): Promise<{ clientSecret: string } | undefined> {
    if (!input.ownAppCredentialId) {
      return
    }
    const credential = await platformCredentialService.lockOwnerAppShared({
      credentialId: input.ownAppCredentialId,
      tx,
    })
    if (
      !credential ||
      credential.clientId !== readMessengerAuthIdentity(input.auth).appId
    ) {
      throw new SystemUserReplaceConflict("credentialChanged")
    }
    return { clientSecret: credential.clientSecret }
  }

  /**
   * Under the credential's shared lock and the row's exclusive lock, re-reads
   * the row and settles whether the replacement still stands: the one blocker
   * rule passes, and the row still holds the token the caller read.
   */
  private async lockForSystemUserReplace(
    input: ReplaceSystemUserAuthInput,
    ownApp: { clientSecret: string } | undefined,
    tx: DatabaseClient,
  ): Promise<{ auth: AuthValue; isConversion: boolean }> {
    const auth = ownApp
      ? { ...input.auth, clientSecret: ownApp.clientSecret }
      : input.auth
    const row = await integrationMessengerRepository.findByIdForUpdate(
      { id: input.id, workspaceId: input.workspaceId },
      tx,
    )
    if (!row) {
      throw new SystemUserReplaceConflict("gone")
    }
    const blocker = findSystemUserReplaceBlocker(row.auth, auth)
    if (blocker) {
      throw new SystemUserReplaceConflict(blocker)
    }
    const current = readMessengerAuthIdentity(row.auth)
    if (current.accessToken !== input.expectedAccessToken) {
      throw new SystemUserReplaceConflict("modified")
    }
    return {
      auth,
      isConversion: current.loginType !== messengerLoginTypes.enum.systemUser,
    }
  }

  /** Pages of one workspace connected with this System User through this app. */
  listBySystemUser(props: {
    workspaceId: string
    appId: string
    systemUserId: string
  }) {
    return integrationMessengerRepository.listBySystemUserInWorkspace(props)
  }

  /**
   * Seeds the row's own `persistentMenus` column with a single branding
   * entry after the live Graph API push succeeds. Callers gate this to rows
   * that don't already have user-configured menu items, so it never
   * clobbers.
   */
  async seedPersistentMenu(props: {
    id: string
    entry: MessengerPersistentMenu
  }): Promise<void> {
    await db
      .update(integrationMessengerModel)
      .set({ persistentMenus: [props.entry] })
      .where(eq(integrationMessengerModel.id, props.id))
  }

  /** Pages the refresh cron may renew: System User page tokens are left out (see the repository filter). */
  findAllForTokenRefresh() {
    return db
      .select({
        id: integrationMessengerModel.id,
        workspaceId: integrationMessengerModel.workspaceId,
        auth: integrationMessengerModel.auth,
      })
      .from(integrationMessengerModel)
      .where(integrationMessengerRepository.autoRefreshableFilter())
  }

  /** One bounded keyset page of connected Pages; see the repository method. */
  listConnectedForWebhookSubscription(input: {
    afterId?: string
    limit: number
  }) {
    return integrationMessengerRepository.listConnectedForWebhookSubscription(
      input,
    )
  }

  findForTokenRefreshByWorkspaceIds(workspaceIds: string[]) {
    if (workspaceIds.length === 0) {
      return Promise.resolve([])
    }
    return db
      .select({
        id: integrationMessengerModel.id,
        workspaceId: integrationMessengerModel.workspaceId,
        auth: integrationMessengerModel.auth,
      })
      .from(integrationMessengerModel)
      .where(
        and(
          inArray(integrationMessengerModel.workspaceId, workspaceIds),
          integrationMessengerRepository.autoRefreshableFilter(),
        ),
      )
  }

  /**
   * Records a failed refresh on a Page: the error text and the connection's
   * `degraded` / `needs_reauth` state. Compare-and-set, in one transaction:
   * it applies only while the row still holds `expectedAccessToken` (the token
   * the failed attempt started from) and is not a System User Page, so a stale
   * failure never lands on a Page that was re-connected or converted meanwhile.
   * Locks Connection first, then the Page row, like every other writer.
   */
  async markTokenRefreshError(props: {
    id: string
    workspaceId: string
    error: string
    isRevoked: boolean
    expectedAccessToken?: string
  }): Promise<void> {
    const page = await this.findPageConnection(props)
    if (!page) {
      logger.warn(
        { integrationId: props.id, workspaceId: props.workspaceId },
        "Unable to mark Messenger token refresh error: integration not found",
      )
      return
    }
    const { target, connection } = page
    const ownerId = connection
      ? await workspaceMemberService.findOwnerUserIdByWorkspaceId({
          workspaceId: props.workspaceId,
        })
      : undefined
    const pendingRelease = createPendingRelease()
    const applied = await db.transaction(async (tx) => {
      const locked = await this.lockConnection(connection, tx)
      const [row] = await tx
        .update(integrationMessengerModel)
        .set({ tokenRefreshError: props.error })
        .where(
          and(
            eq(integrationMessengerModel.id, props.id),
            eq(integrationMessengerModel.workspaceId, props.workspaceId),
            integrationMessengerRepository.autoRefreshableFilter(),
            props.expectedAccessToken
              ? accessTokenMatches(
                  integrationMessengerModel.auth,
                  props.expectedAccessToken,
                )
              : undefined,
          ),
        )
        .returning({ id: integrationMessengerModel.id })
      if (!row) {
        return false
      }
      // A transient failure leaves an inactive connection alone; a revocation always applies.
      if (
        locked &&
        (props.isRevoked || isActiveConnectionStatus(locked.status))
      ) {
        await connectionStateService.transition({
          connectionId: locked.id,
          event: props.isRevoked ? "auth.revoked" : "refresh.transient_failure",
          reason: props.isRevoked ? "token_revoked" : "refresh_failed",
          ownerId,
          tx,
          pendingRelease,
        })
      }
      return true
    })
    if (!applied) {
      logger.info(
        { integrationId: props.id, workspaceId: props.workspaceId },
        "Messenger token refresh failure ignored: the Page was re-connected or converted meanwhile",
      )
      return
    }
    await connectionStateService.releasePendingQuota(pendingRelease.current)
    if (!connection && props.isRevoked) {
      // A channel with no Connection row still has its inbox marked.
      await connectionStateService.markUnhealthyByIdentifier({
        provider: "messenger",
        identifier: target.pageId,
        workspaceId: props.workspaceId,
        inboxId: target.inboxId,
        reason: "token_revoked",
      })
    }
  }

  findByWorkspaceId(workspaceId: string) {
    return db.query.integrationMessengerModel.findMany({
      where: { workspaceId },
    })
  }

  /**
   * Whether a Messenger integration still exists for a Facebook page under a
   * specific Meta app (`clientId`). Cross-workspace by design: the page webhook
   * subscription is global, so a surviving row must block a sibling channel from
   * unsubscribing it.
   */
  async existsForPage(props: {
    pageId: string
    clientId: string
  }): Promise<boolean> {
    const rows = await db
      .select({ id: integrationMessengerModel.id })
      .from(integrationMessengerModel)
      .where(
        and(
          eq(integrationMessengerModel.pageId, props.pageId),
          sql`${integrationMessengerModel.auth} ->> 'clientId' = ${props.clientId}`,
        ),
      )
      .limit(1)

    return rows.length > 0
  }

  /**
   * Load by id with NO workspace scope — delegates to the repository.
   * Callers that separately have a `workspaceId` must compare it themselves
   * (see `coexist/messenger-sync.ts`'s explicit-mismatch branch); this must
   * NOT be used as a substitute for `findByIdForWorkspace`.
   */
  findById(props: { id: string }) {
    return integrationMessengerRepository.findById(props)
  }

  /**
   * Load by Facebook page id with NO workspace scope — for inbound webhooks
   * that have not yet resolved a workspace (e.g. inbox-label sync).
   */
  findByPageIdUnscoped(props: { pageId: string }) {
    return integrationMessengerRepository.findByPageIdUnscoped(props)
  }

  listByWorkspaceIdOrId(
    where: Partial<Pick<IntegrationMessengerModel, "id" | "workspaceId">>,
  ) {
    return db.query.integrationMessengerModel.findMany({
      where,
      orderBy: { createdAt: "asc" },
    })
  }

  async updateTagSync(props: {
    workspaceId: string
    integrationId: string
    enabled: boolean
  }): Promise<Date | null> {
    const updated = await db
      .update(integrationMessengerModel)
      .set({ syncTagEnabledAt: props.enabled ? new Date() : null })
      .where(
        and(
          eq(integrationMessengerModel.id, props.integrationId),
          eq(integrationMessengerModel.workspaceId, props.workspaceId),
        ),
      )
      .returning({
        syncTagEnabledAt: integrationMessengerModel.syncTagEnabledAt,
      })

    if (updated.length === 0) {
      throw notFoundException("Messenger channel not found")
    }

    await this.invalidateCacheTags(`workspaces:${props.workspaceId}#messengers`)

    return updated[0].syncTagEnabledAt
  }

  async updateProfileFields(
    props: { id: string; workspaceId: string },
    data: Record<string, unknown>,
    tx: DatabaseClient,
  ) {
    // Every flow the settings point at (welcome flow, menu buttons, ice
    // breakers): their tpl-res locks are held until the reference commits, so
    // an uninstall that tombstoned one is seen (write refused) or sees it.
    const flowIds = new Set<string>()
    if (typeof data.welcomeFlowId === "string") {
      flowIds.add(data.welcomeFlowId)
    }
    for (const parent of referencedParentsOf({
      persistentMenus: data.persistentMenus,
      conversationStarters: data.conversationStarters,
    })) {
      if (parent.kind === "flow") {
        flowIds.add(parent.resourceId)
      }
    }
    await assertReferencable({
      workspaceId: props.workspaceId,
      parents: [...flowIds].map((resourceId) => ({
        kind: "flow" as const,
        resourceId,
      })),
      tx,
    })
    await tx
      .update(integrationMessengerModel)
      .set(data)
      .where(eq(integrationMessengerModel.id, props.id))
  }

  /**
   * Every Messenger page the user may clone a template onto: the pages of
   * all workspaces where the user is an admin (owner or `superAdmin`),
   * minus the source Facebook Page itself — it may be connected in more than
   * one workspace, so the exclusion is by `pageId`, not by integration id.
   * The same list feeds the picker and authorizes the clone action; the
   * action passes `authoritative` so a just-revoked membership can never be
   * served from cache across a workspace boundary.
   */
  async listCloneTargetsForUser(input: {
    userId: string
    excludePageId?: string | null
    /** Read memberships uncached — required whenever the list authorizes a write. */
    authoritative?: boolean
  }): Promise<IntegrationMessengerModel[]> {
    const members = input.authoritative
      ? await workspaceMemberService.listByUserIdUncached({
          userId: input.userId,
        })
      : await workspaceMemberService.listByUserId({ userId: input.userId })
    const adminWorkspaceIds = Array.from(
      new Set(
        members
          .filter(isWorkspaceAdminMember)
          .map((member) => member.workspaceId),
      ),
    )
    if (adminWorkspaceIds.length === 0) {
      return []
    }

    return await db.query.integrationMessengerModel.findMany({
      where: {
        workspaceId: { in: adminWorkspaceIds },
        pageId: input.excludePageId ? { ne: input.excludePageId } : undefined,
      },
      orderBy: { name: "asc" },
    })
  }

  /**
   * Sets (or clears) the flow started when a partner hands a conversation back.
   * The flow must be an active flow of the same workspace. There is no cache to
   * invalidate: the worker reads the integration row uncached.
   */
  async updateHandoverResumeFlow(input: {
    id: string
    workspaceId: string
    handoverResumeFlowId: string | null
  }): Promise<void> {
    const { id, workspaceId, handoverResumeFlowId } = input
    if (handoverResumeFlowId) {
      const flow = await flowService.findActiveById({
        id: handoverResumeFlowId,
        workspaceId,
      })
      if (!flow) {
        throw notFoundException("Handover flow not found")
      }
    }
    // The flow's lock is held until the reference commits (see WhatsApp).
    const row = await withTemplateLockedTransaction(async (tx) => {
      if (handoverResumeFlowId) {
        await assertReferencable({
          workspaceId,
          parents: [{ kind: "flow", resourceId: handoverResumeFlowId }],
          tx,
        })
      }
      return await integrationMessengerRepository.updateHandoverResumeFlow(
        { id, workspaceId, handoverResumeFlowId },
        tx,
      )
    })
    if (!row) {
      throw notFoundException("Messenger integration not found")
    }
  }

  /**
   * Deletes the integration row and its polymorphic TagChannel entries within
   * the caller's transaction. Coexist teardown, remote unsubscribe, and inbox
   * disconnect stay orchestrated by the caller.
   */
  async disconnect(props: { id: string; tx: DatabaseClient }) {
    await props.tx
      .delete(tagChannelModel)
      .where(
        and(
          eq(tagChannelModel.channelType, channelTypes.enum.messenger),
          eq(tagChannelModel.integrationId, props.id),
        ),
      )
    await props.tx
      .delete(integrationMessengerModel)
      .where(eq(integrationMessengerModel.id, props.id))
  }
}

export const messengerIntegrationService = new MessengerIntegrationService()
