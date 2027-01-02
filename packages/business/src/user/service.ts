import {
  type DatabaseClient,
  db,
  eq,
  inArray,
  toLoggableDatabaseError,
} from "@chatbotx.io/database/client"
import {
  type ConnectionAuthorizationPhase,
  type ConnectSessionErrorCode,
  type ConnectSessionPurpose,
  type IntegrationType,
  integrationTypes,
  userConnectionAuthorizationAad,
} from "@chatbotx.io/database/partials"
import {
  type AnonymousUser,
  accountApiTokenRepository,
  auditLogRepository,
  authAccountRepository,
  connectLinkBundleRepository,
  contactNoteRepository,
  conversationParticipantRepository,
  mobileRefreshTokenRepository,
  oauthAccessTokenRepository,
  oauthConsentRepository,
  oauthRefreshTokenRepository,
  platformAdminRepository,
  sessionRepository,
  tenantRepository,
  unassignUserBatch,
  userDeviceTokenRepository,
  userRepository,
  type WhitelabelAccount,
  workspaceRepository,
} from "@chatbotx.io/database/repositories"
import { ROOT_TENANT_ID, userModel } from "@chatbotx.io/database/schema"
import { setLocalStatementTimeout } from "@chatbotx.io/database/statement-timeout"
import type { UserModel } from "@chatbotx.io/database/types"
import { encryptUtils } from "@chatbotx.io/encryption"
import { withCache } from "@chatbotx.io/redis"
import { type AuthValue, oauth2AuthSchema } from "@chatbotx.io/sdk"
import { QuotaJobAction, quotaQueue } from "@chatbotx.io/worker-config"
import { accountCredentialId } from "../account-api-token/credential-id"
import { accountApiTokenService } from "../account-api-token/service"
import { BaseService } from "../base.service"
import { tenantService } from "../enterprise/tenant/service"
import { ChatbotXException, notFoundException } from "../errors"
import { isEnterprise } from "../keys"
import { logger } from "../logger"
import { resourceDeletionLogService } from "../resource-deletion-log/service"
import { userQuotaService } from "../user-quota/service"
import { releaseSubAccountSlot } from "../user-quota/sub-accounts"
import { nextScheduledDeletionAt } from "../workspace/deletion-schedule"
import { workspaceService } from "../workspace/service"
import { workspaceMemberService } from "../workspace-member/service"
import {
  AnonymousAccountKeptError,
  anonymousAccountUse,
} from "./anonymous-account"
import { isBillingEnabled } from "./entitlements"

const accountDeletionTarget = (user: Pick<UserModel, "id">) => ({
  type: "user" as const,
  id: user.id,
})

/** The user row as read and locked by the deletion request. */
type LockedDeletionUser = NonNullable<
  Awaited<ReturnType<typeof userRepository.findForAccountDeletion>>
>

const DELETION_OVERVIEW_SAMPLE_SIZE = 3
const EMAIL_CACHE_TTL_SECONDS = 300
/** Each account costs one password hash at sign-in, so the list is bounded. */
const MAX_WHITELABEL_ACCOUNTS_PER_EMAIL = 10
const USER_PURGE_RETRY_DELAY_MS = 60 * 60 * 1000
const USER_FINAL_DELETE_STATEMENT_TIMEOUT = "30s"
const USER_REFERENCE_DRAIN_BATCH_SIZE = 5000
const USER_REFERENCE_DRAIN_DEADLINE_MS = 90_000
const USER_REFERENCE_DRAIN_STATEMENT_TIMEOUT = "30s"

export type RecordConnectionAuthorizationInput = {
  /** Null when the actor is not a user (workspace API token): nothing is stored. */
  userId: string | null | undefined
  provider: IntegrationType
  auth: AuthValue
  phase: ConnectionAuthorizationPhase
  /** Null when the connect started without a workspace (first connect). */
  workspaceId: string | null
  purpose?: ConnectSessionPurpose | null
  connectSessionId?: string | null
  candidateCount?: number | null
  unavailableCandidateCount?: number | null
  connectSessionErrorCode?: ConnectSessionErrorCode | null
  /**
   * The browser that produced `auth` was signed in as `userId`. Only such an
   * entry is ever reused; omitted means not verified.
   */
  verifiedActor?: boolean
}

class UserService extends BaseService {
  /**
   * Backs up the user's latest authorization for a provider, encrypted and
   * independent of Connection/channel rows. Best effort: it never throws, so
   * it can never fail a connect, and the plaintext is never logged.
   */
  async recordConnectionAuthorization(
    input: RecordConnectionAuthorizationInput,
  ): Promise<void> {
    const { userId, provider } = input
    if (!userId) {
      logger.debug(
        { provider },
        "Skipping connection authorization backup: no user actor",
      )
      return
    }
    const capturedAt = new Date().toISOString()
    try {
      const parsedProvider = integrationTypes.parse(provider)
      const encryptedAuth = await encryptUtils.encryptObject(
        input.auth,
        userConnectionAuthorizationAad(userId, parsedProvider),
      )
      await userRepository.recordConnectionAuthorization({
        userId,
        provider: parsedProvider,
        entry: {
          encryptedAuth,
          phase: input.phase,
          purpose: input.purpose ?? null,
          workspaceId: input.workspaceId,
          connectSessionId: input.connectSessionId ?? null,
          candidateCount: input.candidateCount ?? null,
          unavailableCandidateCount: input.unavailableCandidateCount ?? null,
          connectSessionErrorCode: input.connectSessionErrorCode ?? null,
          capturedAt,
          verifiedActor: input.verifiedActor === true,
        },
      })
    } catch (error) {
      logger.warn(
        { err: toLoggableDatabaseError(error), userId, provider },
        "Failed to back up connection authorization",
      )
    }
  }

  /**
   * The user's saved OAuth2 grant for a provider, reduced to what a reuse
   * check needs (the stored auth is a secret, invariant 26): the access token
   * and the app it was granted to. `null` when nothing is saved, the entry was
   * not verified as the user's own consent, or the saved
   * auth is not an OAuth2 user grant. Only those fields are parsed: a grant
   * written by a reconnect carries no redirect URL and still counts. Read or
   * decrypt failures propagate: unlike the best-effort backup write, a caller
   * must not mistake a failure for "nothing saved".
   */
  async findReusableAuthorization(input: {
    userId: string
    provider: IntegrationType
  }) {
    const entry = await userRepository.findConnectionAuthorization(input)
    if (!entry?.verifiedActor) {
      return null
    }
    const plaintext = await encryptUtils.decryptText(
      entry.encryptedAuth,
      userConnectionAuthorizationAad(input.userId, input.provider),
    )
    const grant = oauth2AuthSchema
      .pick({ authType: true, clientId: true, tokens: true })
      .safeParse(JSON.parse(plaintext))
    return grant.success
      ? {
          accessToken: grant.data.tokens.accessToken,
          clientId: grant.data.clientId,
        }
      : null
  }

  /**
   * Clear the forced-password-change gate for a user. Called server-side ONLY
   * after better-auth has verified the current password and applied the change —
   * never expose a standalone "clear the flag" path to clients, or a provisioned
   * account could keep its temporary password.
   */
  async clearMustChangePassword(userId: string): Promise<void> {
    await db
      .update(userModel)
      .set({ mustChangePassword: false })
      .where(eq(userModel.id, userId))
  }

  async findById(userId: string): Promise<UserModel | undefined> {
    return await userRepository.findById(userId)
  }

  async findByIdOrFail(userId: string): Promise<UserModel> {
    const user = await this.findById(userId)
    if (!user) {
      throw notFoundException("User not found")
    }
    return user
  }

  /**
   * A user's email through a short-lived cache. For hot-path guards (tenant
   * signup) that compare against a tenant owner's email; the TTL bounds how
   * long a changed email can be stale.
   */
  async findEmailCached(userId: string): Promise<string | null> {
    return await withCache(
      `users:email:${userId}`,
      async () => {
        const user = await db.query.userModel.findFirst({
          where: { id: userId },
          columns: { email: true },
        })
        return user?.email ?? null
      },
      { ttl: EMAIL_CACHE_TTL_SECONDS },
    )
  }

  /**
   * Every whitelabel this email has an account in, at most one account per
   * whitelabel and `MAX_WHITELABEL_ACCOUNTS_PER_EMAIL` in total, verified
   * accounts first.
   *
   * Reveals whose customer an email is: callers must prove the password, or mail
   * the address, and never answer an anonymous request with the result.
   */
  async listWhitelabelAccountsByEmail(
    email: string,
  ): Promise<WhitelabelAccount[]> {
    const accounts = await userRepository.listWhitelabelAccountsByEmail({
      email: email.trim().toLowerCase(),
      limit: MAX_WHITELABEL_ACCOUNTS_PER_EMAIL + 1,
    })
    if (accounts.length > MAX_WHITELABEL_ACCOUNTS_PER_EMAIL) {
      logger.warn(
        { limit: MAX_WHITELABEL_ACCOUNTS_PER_EMAIL },
        "Email has accounts in too many whitelabels; the last ones are ignored",
      )
    }
    return accounts.slice(0, MAX_WHITELABEL_ACCOUNTS_PER_EMAIL)
  }

  async findNameAndEmail(
    userId: string,
  ): Promise<{ name: string | null; email: string | null } | undefined> {
    return await db.query.userModel.findFirst({
      where: { id: userId },
      columns: { name: true, email: true },
    })
  }

  async requestAccountDeletion(props: {
    actor: { userId: string }
    userId: string
  }): Promise<{ scheduledDeletionAt: Date }> {
    if (props.actor.userId !== props.userId) {
      throw new ChatbotXException(
        "Account deletion can only be requested for the current user",
        "forbidden",
        403,
      )
    }

    return await this.scheduleAccountDeletion({
      actorId: props.actor.userId,
      userId: props.userId,
    })
  }

  /**
   * A reseller owner removes one sub-account. Runs the same scheduled deletion
   * as self-service (workspaces scheduled, sessions/tokens revoked, billing
   * closed); the worker purges the user afterwards. The service enforces that
   * the actor owns a tenant and `userId` belongs to it (404 otherwise).
   */
  async requestSubAccountDeletion(props: {
    actorId: string
    userId: string
  }): Promise<{ scheduledDeletionAt: Date }> {
    this.assertNotSelf(props)
    const tenantId = await this.resolveResellerTenantId(props.actorId)
    return await this.scheduleAccountDeletion({ ...props, tenantId })
  }

  /**
   * A platform admin removes one root-tenant user, through the same scheduled
   * deletion as self-service with the admin recorded as the requester.
   *
   * The caller must authorize `actorId` as a platform admin: this method does
   * not check it. Refused with nothing changed: the actor themself (403), a
   * user outside the root tenant (404), and a reseller tenant owner, a platform
   * admin or a user already pending deletion (409). A pending user is refused
   * rather than returned because a repeat does not record the new requester.
   *
   * The caller must run this inside `withAuditContext` from
   * `@chatbotx.io/business/audit`: that import also registers the audit
   * recorder, without which the workspace audit records are dropped, and the
   * context supplies the request's IP, user agent and source.
   *
   * The checks hold at request time only: a `Tenant` or `PlatformAdmin` row
   * added after the request commits does not stop it, and the purge removes it.
   */
  async requestUserDeletionByAdmin(props: {
    actorId: string
    userId: string
  }): Promise<{ scheduledDeletionAt: Date }> {
    this.assertNotSelf(props)
    return await this.scheduleAccountDeletion({
      actorId: props.actorId,
      userId: props.userId,
      tenantId: ROOT_TENANT_ID,
      assertAllowed: async (tx, user) => {
        if (await tenantRepository.findByOwner(props.userId, tx)) {
          throw new ChatbotXException(
            "A reseller tenant owner cannot be deleted by an admin",
            "accountOwnsTenant",
            409,
          )
        }
        if (await platformAdminRepository.findForAuth(props.userId, tx)) {
          throw new ChatbotXException(
            "A platform admin cannot be deleted",
            "accountIsPlatformAdmin",
            409,
          )
        }
        if (user.deletionRequestedAt) {
          throw new ChatbotXException(
            "The account is already pending deletion",
            "accountDeletionPending",
            409,
          )
        }
      },
    })
  }

  /** What removing a sub-account takes with it: a sample + total of its workspaces. */
  async getSubAccountRemovalOverview(props: {
    actorId: string
    userId: string
  }): Promise<{
    workspaces: Array<{ id: string; name: string }>
    totalWorkspaces: number
  }> {
    this.assertNotSelf(props)
    const tenantId = await this.resolveResellerTenantId(props.actorId)
    const user = await userRepository.findById(props.userId)
    if (user?.tenantId !== tenantId) {
      throw notFoundException("User not found")
    }
    const owned = await workspaceRepository.listOwnedSample({
      limit: DELETION_OVERVIEW_SAMPLE_SIZE,
      ownerId: props.userId,
      tenantId,
    })
    return { workspaces: owned.workspaces, totalWorkspaces: owned.total }
  }

  private assertNotSelf(props: { actorId: string; userId: string }): void {
    if (props.actorId === props.userId) {
      throw new ChatbotXException(
        "This action cannot be used to delete your own account",
        "forbidden",
        403,
      )
    }
  }

  private async resolveResellerTenantId(actorId: string): Promise<string> {
    const tenant = await tenantService.findByOwner(actorId)
    if (!tenant) {
      throw new ChatbotXException(
        "Only a reseller can remove sub-accounts",
        "forbidden",
        403,
      )
    }
    return tenant.id
  }

  /**
   * Requests deletion of sub-accounts whose reseller owner already asked to be
   * deleted, at most `maxUsers` per run (the rest wait for the next run). One
   * failing user is logged and skipped so it cannot block the rest. Returns how
   * many were scheduled.
   */
  async requestTenantSubAccountDeletions(props?: {
    limit?: number
    maxUsers?: number
  }): Promise<number> {
    const batchSize = props?.limit ?? 100
    const maxUsers = props?.maxUsers ?? 500
    const deletingTenants = await tenantRepository.listDeletingOwnerTenants()
    if (deletingTenants.length === 0) {
      return 0
    }
    const ownerByTenant = new Map(
      deletingTenants.map(({ tenantId, ownerId }) => [tenantId, ownerId]),
    )
    const tenantIds = [...ownerByTenant.keys()]

    let scheduled = 0
    let failed = 0
    let processed = 0
    // Keyset-page through pending users: a user that keeps failing stays in
    // the pending set, so a plain `limit` would starve everyone after it.
    let afterUserId: string | undefined
    while (processed < maxUsers) {
      const pending =
        await userRepository.listTenantSubAccountsAwaitingDeletion({
          tenantIds,
          afterUserId,
          limit: Math.min(batchSize, maxUsers - processed),
        })
      for (const { userId, tenantId } of pending) {
        processed += 1
        const ownerId = ownerByTenant.get(tenantId)
        if (!ownerId || ownerId === userId) {
          continue
        }
        try {
          await this.scheduleAccountDeletion({
            actorId: ownerId,
            tenantId,
            userId,
          })
          scheduled += 1
        } catch (error) {
          failed += 1
          logger.error(
            { err: error, userId, ownerId },
            "account-deletion: failed to schedule tenant sub-account",
          )
        }
      }
      if (pending.length === 0) {
        break
      }
      afterUserId = pending.at(-1)?.userId
    }
    if (failed > 0) {
      logger.warn(
        { failed, scheduled },
        "account-deletion: tenant sub-account sweep had failures",
      )
    }
    return scheduled
  }

  private async scheduleAccountDeletion(props: {
    actorId: string
    userId: string
    /** When set, the user must belong to this tenant (404 otherwise). */
    tenantId?: string
    /** Runs once the user row is locked, before any write; throw to refuse. */
    assertAllowed?: (
      tx: DatabaseClient,
      user: LockedDeletionUser,
    ) => Promise<void>
  }): Promise<{ scheduledDeletionAt: Date }> {
    const result = await db.transaction(async (tx) => {
      const user = await userRepository.findForAccountDeletion(props.userId, tx)
      if (!user || (props.tenantId && user.tenantId !== props.tenantId)) {
        throw notFoundException("User not found")
      }
      await props.assertAllowed?.(tx, user)

      // Suspend atomically with the deletion request (idempotent, re-run on
      // repeats) so a crash cannot leave a deleting owner with an active tenant.
      const suspendedTenantId = await tenantRepository.setStatusByOwner(
        props.userId,
        "suspended",
        tx,
      )

      if (user.deletionRequestedAt && user.scheduledDeletionAt) {
        await userRepository.clearConnectionAuthorizations(props.userId, tx)
        return {
          removedMembers: [],
          scheduledDeletionAt: user.scheduledDeletionAt,
          scheduledWorkspaceIds: [],
          suspendedTenantId,
        }
      }

      const scheduledWorkspaceIds: string[] = []

      const ownedWorkspaces = await workspaceRepository.listByOwner(
        { ownerId: props.userId },
        tx,
      )
      for (const workspace of ownedWorkspaces) {
        if (!workspace.scheduledDeletionAt) {
          await workspaceService.scheduleDeletion({
            actorId: props.actorId,
            id: workspace.id,
            tx,
          })
          scheduledWorkspaceIds.push(workspace.id)
        }
      }

      // Issuers go in the order `lockLiveIssuer` takes them (account token, then
      // OAuth consent), then the memberships, then the links. A link being
      // issued by this user holds the token and consent locks before it asks for
      // the membership, so deleting either later would close a cycle with it; a
      // link attempt locks the membership before the link, so the links go last.
      // The OAuth rows follow `McpOAuthService.revokeGrant` (consent, refresh,
      // access), all before the login sessions, whose foreign keys lock token
      // rows.
      const deletedTokenIds = await accountApiTokenRepository.deleteAllForUser(
        props.userId,
        tx,
      )

      await oauthConsentRepository.deleteByUserId(props.userId, tx)
      await oauthRefreshTokenRepository.deleteByUserId(props.userId, tx)
      await oauthAccessTokenRepository.deleteByUserId(props.userId, tx)
      const removedMembers =
        await workspaceMemberService.removeForAccountDeletion({
          tx,
          userId: props.userId,
        })

      const requestedAt = new Date()
      const scheduledDeletionAt = nextScheduledDeletionAt()
      await userRepository.markDeletionRequested(
        {
          userId: props.userId,
          requestedAt,
          scheduledDeletionAt,
        },
        tx,
      )
      await resourceDeletionLogService.recordRequest({
        resource: accountDeletionTarget(user),
        requestedByUserId: props.actorId,
        status: "pending",
        tx,
      })

      await sessionRepository.deleteByUserId(props.userId, tx)
      await mobileRefreshTokenRepository.revokeAllForUser(
        props.userId,
        requestedAt,
        tx,
      )
      await userDeviceTokenRepository.deleteByUserId(props.userId, tx)
      // Links issued by these tokens die with them, in the same transaction (the
      // link rows come last, after the issuer and membership locks, as everywhere).
      for (const tokenId of deletedTokenIds) {
        const issuerCredentialId = accountCredentialId(tokenId)
        await connectLinkBundleRepository.revokeByIssuerCredential(
          { issuerCredentialId },
          tx,
        )
      }
      // Links the user issued directly (builder session, MCP OAuth, mobile).
      await connectLinkBundleRepository.revokeByIssuerUser(
        { issuerUserId: props.userId },
        tx,
      )
      await authAccountRepository.clearTokensByUserId(props.userId, tx)
      await userRepository.clearConnectionAuthorizations(props.userId, tx)

      return {
        removedMembers,
        scheduledDeletionAt,
        scheduledWorkspaceIds,
        suspendedTenantId,
      }
    })

    if (result.suspendedTenantId) {
      await tenantService.invalidateStatusCaches(
        result.suspendedTenantId,
        props.userId,
      )
    }

    await accountApiTokenService.invalidateForUser(props.userId)
    await Promise.all(
      result.scheduledWorkspaceIds.map(
        async (id) =>
          await workspaceService.finalizeScheduledDeletion({
            actorId: props.actorId,
            id,
          }),
      ),
    )
    await workspaceMemberService.finalizeAccountDeletionMembershipRemovals(
      result.removedMembers,
    )
    if (await this.mayHaveBilling(props.userId)) {
      await this.requestBillingClosure(props.userId)
    }
    return {
      scheduledDeletionAt: result.scheduledDeletionAt,
    }
  }

  /**
   * What deleting the account takes with it, for the confirmation UI: the
   * user's own workspaces plus, for a reseller, a sample and the total of the
   * sub-account workspaces of their tenant.
   */
  async getAccountDeletionOverview(props: {
    userId: string
    ownWorkspaces: Array<{ id: string; name: string }>
  }): Promise<{
    isReseller: boolean
    ownedWorkspaces: Array<{ id: string; name: string }>
    totalWorkspaces: number
  }> {
    const tenant = await tenantService.findByOwner(props.userId)
    if (!tenant) {
      return {
        isReseller: false,
        ownedWorkspaces: props.ownWorkspaces,
        totalWorkspaces: props.ownWorkspaces.length,
      }
    }
    const subAccounts =
      await workspaceRepository.listTenantSubAccountWorkspaces({
        limit: DELETION_OVERVIEW_SAMPLE_SIZE,
        resellerId: props.userId,
        tenantId: tenant.id,
      })
    return {
      isReseller: true,
      ownedWorkspaces: [...props.ownWorkspaces, ...subAccounts.workspaces],
      totalWorkspaces: props.ownWorkspaces.length + subAccounts.total,
    }
  }

  /**
   * Whether deleting this user must wait for billing to close. A self-hosted
   * Enterprise whose license lost `billing` still has the subscriptions it
   * sold, so a quota row the billing worker published (`planStatus`) counts
   * as billed too.
   */
  private async mayHaveBilling(userId: string): Promise<boolean> {
    if (await isBillingEnabled()) {
      return true
    }
    if (!isEnterprise()) {
      return false
    }
    return Boolean(await userQuotaService.getPlanStatus(userId))
  }

  /**
   * Asks the enterprise quota-worker to cancel the user's
   * subscription (immediately, no refund). With `purgeDue` (the purge gate
   * only) the worker also stamps `billingClosedAt`. Best effort: the purge
   * gate re-requests it until the stamp exists. Callers check
   * {@link mayHaveBilling} first, so it runs once per pass.
   */
  private async requestBillingClosure(
    userId: string,
    { purgeDue = false }: { purgeDue?: boolean } = {},
  ): Promise<void> {
    try {
      // One pending job per user: the purge retry re-requests every hour and
      // must not pile up duplicates. Removed on finish so a later retry can
      // enqueue again.
      await quotaQueue.add(
        QuotaJobAction.closeBillingForDeletedUser,
        {
          type: QuotaJobAction.closeBillingForDeletedUser,
          data: purgeDue ? { userId, purgeDue } : { userId },
        },
        {
          jobId: `closeBilling-${userId}`,
          removeOnComplete: true,
          removeOnFail: true,
        },
      )
    } catch (error) {
      logger.error(
        { err: error, userId },
        "account-deletion: failed to request billing closure",
      )
    }
  }

  /**
   * Cross-repo contract (enterprise quota-worker): called on a `purgeDue` job
   * once the user has no running subscription (any is canceled immediately,
   * without refund, first). Never called on the request-time job, so a
   * subscription created during the grace period is still caught.
   * Returns false when the user is gone or never asked for deletion.
   */
  async markBillingClosed(userId: string): Promise<boolean> {
    return await userRepository.markBillingClosed({
      userId,
      closedAt: new Date(),
    })
  }

  /**
   * Accounts left by the removed anonymous sign-in, for the cleanup script.
   * `userId` narrows the list to that account; an empty string does not filter.
   */
  async listAnonymousAccounts(input: {
    afterUserId: string | null
    limit: number
    userId?: string
  }): Promise<AnonymousUser[]> {
    return await userRepository.listAnonymous(input)
  }

  /**
   * {@link requestAccountDeletion} for the cleanup script, which listed the
   * account earlier: checks again, under the user row lock, that it is still
   * anonymous, owns no tenant and (unless `includeUsed`) is unused. Throws
   * `AnonymousAccountKeptError` with nothing changed otherwise.
   *
   * The lock (`FOR UPDATE`) conflicts with the key-share lock a foreign key
   * takes, so a transaction that adds a workspace, membership, `Account` or
   * `Tenant` for this user either commits first and is seen here, or waits for
   * this one. It does not stop such a row from being added
   * after the request commits (the purge handles those), nor writes without a
   * foreign key to the user (Redis, the billing database).
   */
  async requestAnonymousAccountDeletion(input: {
    includeUsed: boolean
    userId: string
  }): Promise<{ scheduledDeletionAt: Date }> {
    return await this.scheduleAccountDeletion({
      actorId: input.userId,
      userId: input.userId,
      assertAllowed: async (tx) => {
        const [account] = await userRepository.listAnonymous(
          { afterUserId: null, limit: 1, userId: input.userId },
          tx,
        )
        const use = account && anonymousAccountUse(account)
        if (!(use === "empty" || (use === "used" && input.includeUsed))) {
          throw new AnonymousAccountKeptError(use)
        }
      },
    })
  }

  async listDueDeletedUserIds(props?: {
    limit?: number
    now?: Date
  }): Promise<string[]> {
    return await userRepository.listDueForPurge({
      limit: props?.limit ?? 100,
      now: props?.now ?? new Date(),
    })
  }

  async drainUserReferences(userId: string): Promise<boolean> {
    const deadlineAt = Date.now() + USER_REFERENCE_DRAIN_DEADLINE_MS
    const drainers: Array<(tx: DatabaseClient) => Promise<number>> = [
      async (tx) =>
        await unassignUserBatch(userId, USER_REFERENCE_DRAIN_BATCH_SIZE, tx),
      async (tx) =>
        await auditLogRepository.detachUserBatch(
          userId,
          USER_REFERENCE_DRAIN_BATCH_SIZE,
          tx,
        ),
      async (tx) =>
        await contactNoteRepository.detachAuthorBatch(
          userId,
          USER_REFERENCE_DRAIN_BATCH_SIZE,
          tx,
        ),
      async (tx) =>
        await conversationParticipantRepository.deleteByUserBatch(
          userId,
          USER_REFERENCE_DRAIN_BATCH_SIZE,
          tx,
        ),
    ]

    for (;;) {
      let drained = 0
      for (const drain of drainers) {
        if (Date.now() >= deadlineAt) {
          return false
        }
        drained += await db.transaction(async (tx) => {
          await setLocalStatementTimeout(
            tx,
            USER_REFERENCE_DRAIN_STATEMENT_TIMEOUT,
          )
          return await drain(tx)
        })
      }

      if (drained === 0) {
        return true
      }
    }
  }

  async purgeDeletedUser(
    userId: string,
  ): Promise<"deleted" | "pending" | "notDue"> {
    const now = new Date()
    const user = await this.findById(userId)
    if (
      !(user?.deletionRequestedAt && user.scheduledDeletionAt) ||
      user.scheduledDeletionAt > now
    ) {
      return "notDue"
    }

    const deletionRequestedAt = user.deletionRequestedAt

    try {
      const ownedWorkspaces = await workspaceRepository.listByOwner({
        ownerId: userId,
      })
      if (ownedWorkspaces.length > 0) {
        for (const workspace of ownedWorkspaces) {
          if (workspace.scheduledDeletionAt) {
            continue
          }
          logger.error(
            { userId, workspaceId: workspace.id },
            "account-deletion: rescheduling canceled owned workspace",
          )
          await workspaceService.scheduleDeletion({
            actorId: userId,
            id: workspace.id,
          })
        }
        await userRepository.postponePurge({
          userId,
          until: new Date(Date.now() + USER_PURGE_RETRY_DELAY_MS),
        })
        return "pending"
      }

      const tenant = await tenantRepository.findByOwner(userId)
      if (
        tenant &&
        (await tenantRepository.hasDependents({
          tenantId: tenant.id,
          ownerId: userId,
        }))
      ) {
        await userRepository.postponePurge({
          userId,
          until: new Date(Date.now() + USER_PURGE_RETRY_DELAY_MS),
        })
        return "pending"
      }

      if (!(await this.drainUserReferences(userId))) {
        await userRepository.postponePurge({
          userId,
          until: new Date(Date.now() + USER_PURGE_RETRY_DELAY_MS),
        })
        return "pending"
      }

      // Billing lives in the enterprise control plane. Purging first would
      // leave the subscription charging a deleted user, and would cascade away
      // the usage and the reseller's Stripe key needed to close it. This runs
      // after every other gate: the stamp is kept once written, so stamping
      // earlier would let a subscription created while those gates postpone
      // the purge (hours or days) survive the delete.
      if (!user.billingClosedAt && (await this.mayHaveBilling(userId))) {
        await this.requestBillingClosure(userId, { purgeDue: true })
        await userRepository.postponePurge({
          userId,
          until: new Date(Date.now() + USER_PURGE_RETRY_DELAY_MS),
        })
        return "pending"
      }

      let tenantDomains: string[] = []

      const outcome = await db.transaction(async (tx) => {
        await setLocalStatementTimeout(tx, USER_FINAL_DELETE_STATEMENT_TIMEOUT)

        const locked = await userRepository.findForAccountDeletion(userId, tx)
        if (
          !(
            locked?.deletionRequestedAt &&
            locked.scheduledDeletionAt &&
            locked.scheduledDeletionAt <= now
          )
        ) {
          return "notDue" as const
        }

        if (tenant) {
          await authAccountRepository.deleteByUserId(userId, tx)
          tenantDomains = await tenantRepository.deleteCustomDomains(
            tenant.id,
            tx,
          )
          await tenantRepository.deleteById(tenant.id, tx)
        }

        // Due under the row lock, so a false here is an invariant violation:
        // throw so the transaction rolls back instead of committing a partial
        // delete.
        if (!(await userRepository.deleteIfDue({ userId, now, tx }))) {
          throw new Error("account-deletion: user no longer due under lock")
        }

        const pendingLogId = await resourceDeletionLogService.findPendingId({
          resource: accountDeletionTarget(user),
          tx,
        })
        if (pendingLogId) {
          await resourceDeletionLogService.completePending({
            id: pendingLogId,
            tx,
          })
        } else {
          await resourceDeletionLogService.recordHistoricalRequest({
            resource: accountDeletionTarget(user),
            requestedAt: deletionRequestedAt,
            requestedByUserId: userId,
            status: "completed",
            tx,
          })
        }
        return "deleted" as const
      })

      if (outcome === "deleted" && tenant) {
        await tenantService.invalidateDeletedTenant({
          tenantId: tenant.id,
          ownerId: userId,
          domains: tenantDomains,
        })
      }
      if (
        outcome === "deleted" &&
        user.tenantId !== ROOT_TENANT_ID &&
        !user.isAnonymous
      ) {
        // Best-effort: the scheduled pool reconcile recounts and corrects it.
        try {
          await releaseSubAccountSlot(user.tenantId)
        } catch (err) {
          logger.warn(
            { err, userId, tenantId: user.tenantId },
            "account-deletion: failed to release sub-account slot",
          )
        }
      }
      return outcome
    } catch (error) {
      try {
        await userRepository.postponePurge({
          userId,
          until: new Date(Date.now() + USER_PURGE_RETRY_DELAY_MS),
        })
      } catch (postponeError) {
        logger.error(
          { err: postponeError, userId },
          "account-deletion: failed to postpone user purge",
        )
      }
      throw error
    }
  }

  /**
   * Of the given ids, the ones that still have a `User` row. Used to drop ids
   * that outlived their user — a deleted `User` cascades its `UserQuota` row but
   * not the Redis live-counter key, so reconciling such a ghost id would violate
   * the `UserQuota → User` foreign key on every run.
   */
  async listExistingIds(input: { ids: string[] }): Promise<string[]> {
    if (input.ids.length === 0) {
      return []
    }

    const rows = await db
      .select({ id: userModel.id })
      .from(userModel)
      .where(inArray(userModel.id, input.ids))

    return rows.map((row) => row.id)
  }
}

export const userService = new UserService()
