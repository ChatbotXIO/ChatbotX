import type {
  ConnectSessionModel,
  UserModel,
} from "@chatbotx.io/database/types"
import {
  FacebookAdsException,
  isGraphTransportError,
} from "@chatbotx.io/integration-facebook-ads"
import {
  isTiktokAdsTransportError,
  type TiktokAdsAppCredential,
  TiktokAdsException,
} from "@chatbotx.io/integration-tiktok-ads"
import type {
  ConnectErrorQueryCode,
  ConnectSessionErrorCode,
} from "@chatbotx.io/utils/connection"
import {
  assertAdsConnectionAllowed,
  isAdsConnectionAllowed,
} from "../ads-analytics/network-visibility"
import { withAuditContext } from "../audit/context"
import { connectSessionService } from "../connect-session"
import { ChatbotXException, notFoundException } from "../errors"
import { integrationTiktokAdsService } from "../integration-tiktok-ads"
import { logger } from "../logger"
import { workspaceMemberService } from "../workspace-member"
import { hasWorkspacePermission } from "../workspace-member/permissions"
import { resolveWorkspaceAccess } from "../workspace-support-access/resolve-access"
import {
  AdsCodeConsumedError,
  type AdsCredentialConfig,
  exchangeAdsGrant,
} from "./exchange"
import {
  ADS_SESSION_PROVIDERS,
  type AdsConnectPurpose,
  type AdsConnectRequestContext,
  type AdsConnectSession,
  adsConnectionTargetOf,
  adsConnectRequestContextSchemas,
} from "./request-context"
import { ADS_CONNECT_STRATEGIES } from "./strategies"
import {
  exchangeTiktokAdsGrant,
  type TiktokAdsExchangedGrant,
} from "./tiktok-exchange"

type AdsConnectFailure = {
  /** Stored on the session (`ConnectSession.errorCode`, DB CHECK-constrained). */
  errorCode: ConnectSessionErrorCode
  /** Carried in `?connect_error=` on the return URL. */
  queryCode: ConnectErrorQueryCode
}

const STATE_MISMATCH: AdsConnectFailure = {
  errorCode: "state_mismatch",
  queryCode: "state_mismatch",
}
const PERMISSION_DENIED: AdsConnectFailure = {
  errorCode: "state_mismatch",
  queryCode: "permission_denied",
}
const EXCHANGE_FAILED: AdsConnectFailure = {
  errorCode: "exchange_failed",
  queryCode: "exchange_failed",
}
const PROVIDER_ERROR: AdsConnectFailure = {
  errorCode: "provider_error",
  queryCode: "provider_error",
}
/** A transient failure after the code was consumed: the session ends, the user reconnects. */
const UNAVAILABLE_AFTER_CODE: AdsConnectFailure = {
  errorCode: "provider_error",
  queryCode: "provider_unavailable",
}
const INTERNAL_ERROR: AdsConnectFailure = {
  errorCode: "internal_error",
  queryCode: "internal_error",
}

type ActorResolution =
  | { failure: AdsConnectFailure; userId?: never }
  | { userId: string; failure?: never }

/** One provider's way to exchange the callback code for a grant and store it. */
interface AdsGrantFlow<Grant> {
  /** Releases a grant that will never be stored (a token that does not expire would otherwise be orphaned). Best effort. */
  discard?: (grant: Grant, workspaceId: string) => Promise<void>
  exchange: () => Promise<Grant>
  /** An exchange failure the provider answered (rejected the code), not a transport one. */
  isRejection: (cause: unknown) => boolean
  /** An exchange failure worth retrying: no answer, a timeout, a 5xx. */
  isTransient: (cause: unknown) => boolean
  store: (
    grant: Grant,
    target: { workspaceId: string; userId: string },
  ) => Promise<void>
}

/** What every provider's completion needs from the callback request. */
interface AdsCompletionContext {
  request: { ipAddress?: string; userAgent?: string }
  session: AdsConnectSession
  /** The signed-in user of the callback request, if any. */
  user: Pick<UserModel, "id" | "email"> | null
}

interface StartAdsConnectInput<P extends AdsConnectPurpose> {
  actorUserId: string
  /** See `ConnectSessionService.create`: set the returned secret as the browser's cookie. */
  bindToBrowser: boolean
  originHost: string
  platformOwnerId: string
  purpose: P
  requestContext: AdsConnectRequestContext<P>
  /** Application-relative path the callback returns to. */
  returnUrl: string
  workspaceId: string
}

interface CompleteAdsAuthorizationInput extends AdsCompletionContext {
  callbackUrl: string
  code: string
  credentialConfig: AdsCredentialConfig
}

interface CompleteTiktokAdsAuthorizationInput extends AdsCompletionContext {
  /** The `auth_code` TikTok appended to the redirect. */
  authCode: string
  credential: TiktokAdsAppCredential
}

class AdsConnectService {
  /**
   * Mints the `ConnectSession` a Meta Ads OAuth dialog is bound to. The caller
   * has asserted the `ads` permission; the bound target is validated here so
   * a stale integration id fails before the user leaves for Meta.
   */
  async startSession<P extends AdsConnectPurpose>(
    input: StartAdsConnectInput<P>,
  ): Promise<{
    session: ConnectSessionModel
    nonce: string
    browserBindingSecret: string | null
  }> {
    const requestContext = adsConnectRequestContextSchemas[input.purpose].parse(
      input.requestContext,
    )
    const target = adsConnectionTargetOf(input.purpose, requestContext)
    if (target) {
      await assertAdsConnectionAllowed({
        workspaceId: input.workspaceId,
        target,
      })
    }
    const strategy = ADS_CONNECT_STRATEGIES[input.purpose]
    // TikTok binds nothing beyond the workspace: the parsed context is the check.
    if (strategy && !(await strategy(requestContext, input.workspaceId))) {
      throw notFoundException("Ads connection target not found")
    }
    return await connectSessionService.create({
      workspaceId: input.workspaceId,
      // The only Meta callback registered with the Facebook app; TikTok Ads has its own provider and callback.
      provider: ADS_SESSION_PROVIDERS[input.purpose],
      purpose: input.purpose,
      actorUserId: input.actorUserId,
      platformOwnerId: input.platformOwnerId,
      originHost: input.originHost,
      returnUrl: input.returnUrl,
      requestContext,
      bindToBrowser: input.bindToBrowser,
    })
  }

  /**
   * Completes the OAuth callback of an Ads `ConnectSession`. Returns the
   * `connect_error` code the return page should show, or `undefined` when the
   * session completed or this request was a replay with nothing to do.
   */
  async completeAdsAuthorization(
    input: CompleteAdsAuthorizationInput,
  ): Promise<ConnectErrorQueryCode | undefined> {
    const { session } = input
    return await this.complete(input, input.code, async () => {
      const store = await ADS_CONNECT_STRATEGIES[session.purpose]?.(
        session.requestContext,
        session.workspaceId,
      )
      if (!store) {
        return
      }
      return {
        exchange: () =>
          exchangeAdsGrant(
            input.credentialConfig,
            input.code,
            input.callbackUrl,
          ),
        store: (grant, target) => store({ ...grant, ...target }),
        isTransient: isGraphTransportError,
        isRejection: (cause) => cause instanceof FacebookAdsException,
      } satisfies AdsGrantFlow<Awaited<ReturnType<typeof exchangeAdsGrant>>>
    })
  }

  /** The `tiktok_ads` counterpart of {@link completeAdsAuthorization}: same session checks, TikTok exchange and store. */
  async completeTiktokAdsAuthorization(
    input: CompleteTiktokAdsAuthorizationInput,
  ): Promise<ConnectErrorQueryCode | undefined> {
    // The session's own start wrote its bound context (`{}`), so there is no target to re-check.
    return await this.complete(
      input,
      input.authCode,
      () =>
        ({
          exchange: () =>
            exchangeTiktokAdsGrant(input.credential, input.authCode),
          discard: (grant, workspaceId) =>
            integrationTiktokAdsService.discardUnstoredGrant({
              workspaceId,
              accessToken: grant.auth.accessToken,
            }),
          store: (grant, target) =>
            integrationTiktokAdsService.upsert({
              workspaceId: target.workspaceId,
              auth: grant.auth,
              scopes: grant.scopes,
              advertisers: grant.advertisers,
            }),
          isTransient: isTiktokAdsTransportError,
          isRejection: (cause) => cause instanceof TiktokAdsException,
        }) satisfies AdsGrantFlow<TiktokAdsExchangedGrant>,
    )
  }

  /**
   * The checks and state transitions every Ads provider shares: stale session,
   * actor and permission, the bound target, the single-use claim, then the
   * provider's exchange and store.
   */
  private async complete<Grant>(
    input: AdsCompletionContext,
    code: string,
    createFlow: () =>
      | AdsGrantFlow<Grant>
      | undefined
      | Promise<AdsGrantFlow<Grant> | undefined>,
  ): Promise<ConnectErrorQueryCode | undefined> {
    const { session } = input
    // An expired link is the one stale state the user must be told about.
    // Completed and failed are replays whose first request already showed the
    // outcome, and an in-flight one belongs to another request: nothing to do.
    if (session.status === "expired") {
      return "expired"
    }
    if (session.status !== "pending") {
      return
    }
    const key = { id: session.id, workspaceId: session.workspaceId }

    const actor = await this.resolveActor(input)
    if (actor.failure) {
      await this.failPending(key, actor.failure)
      return actor.failure.queryCode
    }
    // Checked again at the callback: a network hidden while the person was at the provider
    // must not get a new connection from a session started before.
    const policyRefusal = await this.refusalByPolicy(session)
    if (policyRefusal) {
      await this.failPending(key, policyRefusal)
      return policyRefusal.queryCode
    }
    const flow = await createFlow()
    if (!flow) {
      logger.info(
        {
          sessionId: session.id,
          workspaceId: session.workspaceId,
          purpose: session.purpose,
        },
        "Ads connect target is invalid or no longer belongs to the workspace",
      )
      await this.failPending(key, STATE_MISMATCH)
      return STATE_MISMATCH.queryCode
    }
    if (!code) {
      await this.failPending(key, PROVIDER_ERROR)
      return PROVIDER_ERROR.queryCode
    }

    try {
      await connectSessionService.claimCompletion(key)
    } catch (err) {
      if (
        err instanceof ChatbotXException &&
        err.code === "connectSessionExpired"
      ) {
        logger.debug(
          { err, sessionId: session.id },
          "Ads connect replay ignored",
        )
        return
      }
      throw err
    }

    return await this.exchangeAndStore(input, flow, actor.userId)
  }

  /** The white-label refusal of a callback: a session without a valid target, or a new connection the tenant now hides. */
  private async refusalByPolicy(
    session: AdsCompletionContext["session"],
  ): Promise<AdsConnectFailure | null> {
    const target = adsConnectionTargetOf(
      session.purpose,
      session.requestContext,
    )
    if (!target) {
      return STATE_MISMATCH
    }
    return (await isAdsConnectionAllowed({
      workspaceId: session.workspaceId,
      target,
    }))
      ? null
      : PERMISSION_DENIED
  }

  private async resolveActor(
    input: AdsCompletionContext,
  ): Promise<ActorResolution> {
    const { session, user } = input
    if (!user || user.id !== session.actorUserId) {
      logger.info(
        { sessionId: session.id, workspaceId: session.workspaceId },
        "Ads connect callback by a user who did not start it",
      )
      return { failure: STATE_MISMATCH }
    }
    // The actor may have lost the role the start required while at the provider.
    if (!(await this.canManageAds(session.workspaceId, user))) {
      logger.info(
        { sessionId: session.id, workspaceId: session.workspaceId },
        "Ads connect callback: actor no longer holds the ads permission",
      )
      return { failure: PERMISSION_DENIED }
    }
    return { userId: user.id }
  }

  private async exchangeAndStore<Grant>(
    input: AdsCompletionContext,
    flow: AdsGrantFlow<Grant>,
    userId: string,
  ): Promise<ConnectErrorQueryCode | undefined> {
    const { session, request } = input
    const key = { id: session.id, workspaceId: session.workspaceId }
    let exchanged: Grant | undefined
    try {
      exchanged = await flow.exchange()
      // Complete first: a cancel or expiry during the exchange then stores
      // nothing (`connectSessionExpired`, settled below as `expired`).
      await connectSessionService.completeAuthorization(key)
    } catch (err) {
      await this.discardGrant(flow, exchanged, session)
      return await this.settleFailedExchange(key, err, flow)
    }

    try {
      // The stores audit through the ALS actor, which this raw OAuth route
      // never populates.
      await withAuditContext(
        {
          userId,
          workspaceId: session.workspaceId,
          ipAddress: request.ipAddress,
          userAgent: request.userAgent,
        },
        () =>
          flow.store(exchanged, { workspaceId: session.workspaceId, userId }),
      )
    } catch (err) {
      logger.error({ err, sessionId: session.id }, "Ads connect store failed")
      await this.discardGrant(flow, exchanged, session)
      // The session already completed, so it must not read as a success.
      await connectSessionService.fail({
        ...key,
        errorCode: INTERNAL_ERROR.errorCode,
        statuses: ["completed"],
      })
      return INTERNAL_ERROR.queryCode
    }
  }

  /** Best effort: the failure the user sees is the one that stopped the store, not a failed release. */
  private async discardGrant<Grant>(
    flow: AdsGrantFlow<Grant>,
    grant: Grant | undefined,
    session: { id: string; workspaceId: string },
  ): Promise<void> {
    if (grant === undefined || !flow.discard) {
      return
    }
    try {
      await flow.discard(grant, session.workspaceId)
    } catch (err) {
      logger.warn(
        { err, sessionId: session.id },
        "Ads connect could not discard a grant",
      )
    }
  }

  /**
   * The one place a failed exchange is classified. Only a transient failure
   * before the single-use code was accepted releases the claim for a retry;
   * once the code is consumed a retry could only fail, so the session ends
   * terminally while the user is still told to try again.
   */
  private async settleFailedExchange(
    key: { id: string; workspaceId: string },
    err: unknown,
    flow: Pick<AdsGrantFlow<unknown>, "isRejection" | "isTransient">,
  ): Promise<ConnectErrorQueryCode | undefined> {
    if (
      err instanceof ChatbotXException &&
      err.code === "connectSessionExpired"
    ) {
      logger.warn(
        { err, sessionId: key.id },
        "Ads connect session was cancelled or expired before the token was stored",
      )
      return "expired"
    }
    const isCodeConsumed = err instanceof AdsCodeConsumedError
    const cause = isCodeConsumed ? err.cause : err
    if (flow.isTransient(cause) && !isCodeConsumed) {
      logger.warn(
        { err, sessionId: key.id },
        "Ads connect exchange hit a retryable provider error — left active for retry",
      )
      await connectSessionService.releaseAuthorization(key)
      return "provider_unavailable"
    }
    let failure = INTERNAL_ERROR
    if (flow.isTransient(cause)) {
      failure = UNAVAILABLE_AFTER_CODE
    } else if (flow.isRejection(cause)) {
      failure = EXCHANGE_FAILED
    }
    logger.error({ err, sessionId: key.id }, "Ads connect callback failed")
    await connectSessionService.fail({
      ...key,
      errorCode: failure.errorCode,
      statuses: ["authorized"],
    })
    return failure.queryCode
  }

  private async failPending(
    key: { id: string; workspaceId: string },
    failure: AdsConnectFailure,
  ): Promise<void> {
    await connectSessionService.fail({
      ...key,
      errorCode: failure.errorCode,
      statuses: ["pending"],
    })
  }

  private async canManageAds(
    workspaceId: string,
    user: Pick<UserModel, "id" | "email">,
  ): Promise<boolean> {
    const access = await resolveWorkspaceAccess({
      realMember: await workspaceMemberService.findMembership({
        workspaceId,
        userId: user.id,
      }),
      workspaceId,
      user,
    })
    return Boolean(
      access && hasWorkspacePermission(access.member.permissions, "ads"),
    )
  }
}

export const adsConnectService = new AdsConnectService()
