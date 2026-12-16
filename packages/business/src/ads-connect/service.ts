import type {
  ConnectSessionModel,
  UserModel,
} from "@chatbotx.io/database/types"
import {
  FacebookAdsException,
  isGraphTransportError,
} from "@chatbotx.io/integration-facebook-ads"
import type {
  ConnectErrorQueryCode,
  ConnectSessionErrorCode,
} from "@chatbotx.io/utils/connection"
import { withAuditContext } from "../audit/context"
import { connectSessionService } from "../connect-session"
import { ChatbotXException, notFoundException } from "../errors"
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
  type AdsConnectPurpose,
  type AdsConnectRequestContext,
  type AdsConnectSession,
  adsConnectRequestContextSchemas,
} from "./request-context"
import { ADS_CONNECT_STRATEGIES, type StoreAdsGrant } from "./strategies"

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

type StoreResolution =
  | { failure: AdsConnectFailure; store?: never; userId?: never }
  | { store: StoreAdsGrant; userId: string; failure?: never }

interface StartAdsConnectInput<P extends AdsConnectPurpose> {
  actorUserId: string
  originHost: string
  platformOwnerId: string
  purpose: P
  requestContext: AdsConnectRequestContext<P>
  /** Application-relative path the callback returns to. */
  returnUrl: string
  workspaceId: string
}

interface CompleteAdsAuthorizationInput {
  callbackUrl: string
  code: string
  credentialConfig: AdsCredentialConfig
  request: { ipAddress?: string; userAgent?: string }
  session: AdsConnectSession
  /** The signed-in user of the callback request, if any. */
  user: Pick<UserModel, "id" | "email"> | null
}

class AdsConnectService {
  /**
   * Mints the `ConnectSession` a Meta Ads OAuth dialog is bound to. The caller
   * has asserted the `ads` permission; the bound target is validated here so
   * a stale integration id fails before the user leaves for Meta.
   */
  async startSession<P extends AdsConnectPurpose>(
    input: StartAdsConnectInput<P>,
  ): Promise<{ session: ConnectSessionModel; nonce: string }> {
    const requestContext = adsConnectRequestContextSchemas[input.purpose].parse(
      input.requestContext,
    )
    const store = await ADS_CONNECT_STRATEGIES[input.purpose](
      requestContext,
      input.workspaceId,
    )
    if (!store) {
      throw notFoundException("Ads connection target not found")
    }
    return await connectSessionService.create({
      workspaceId: input.workspaceId,
      // The only Meta callback registered with the Facebook app.
      provider: "messenger",
      purpose: input.purpose,
      actorUserId: input.actorUserId,
      platformOwnerId: input.platformOwnerId,
      originHost: input.originHost,
      returnUrl: input.returnUrl,
      requestContext,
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

    const stored = await this.resolveStore(input)
    if (stored.failure) {
      await this.failPending(key, stored.failure)
      return stored.failure.queryCode
    }
    if (!input.code) {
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

    return await this.exchangeAndStore(input, stored.store, stored.userId)
  }

  private async resolveStore(
    input: CompleteAdsAuthorizationInput,
  ): Promise<StoreResolution> {
    const { session, user } = input
    if (!user || user.id !== session.actorUserId) {
      logger.info(
        { sessionId: session.id, workspaceId: session.workspaceId },
        "Ads connect callback by a user who did not start it",
      )
      return { failure: STATE_MISMATCH }
    }
    // The actor may have lost the role the start required while at Meta.
    if (!(await this.canManageAds(session.workspaceId, user))) {
      logger.info(
        { sessionId: session.id, workspaceId: session.workspaceId },
        "Ads connect callback: actor no longer holds the ads permission",
      )
      return { failure: PERMISSION_DENIED }
    }
    const store = await ADS_CONNECT_STRATEGIES[session.purpose](
      session.requestContext,
      session.workspaceId,
    )
    if (!store) {
      logger.info(
        {
          sessionId: session.id,
          workspaceId: session.workspaceId,
          purpose: session.purpose,
        },
        "Ads connect target is invalid or no longer belongs to the workspace",
      )
      return { failure: STATE_MISMATCH }
    }
    return { store, userId: user.id }
  }

  private async exchangeAndStore(
    input: CompleteAdsAuthorizationInput,
    store: StoreAdsGrant,
    userId: string,
  ): Promise<ConnectErrorQueryCode | undefined> {
    const { session, request } = input
    const key = { id: session.id, workspaceId: session.workspaceId }
    let exchanged: Awaited<ReturnType<typeof exchangeAdsGrant>>
    try {
      exchanged = await exchangeAdsGrant(
        input.credentialConfig,
        input.code,
        input.callbackUrl,
      )
      // Complete first: a cancel or expiry during the exchange then stores
      // nothing (`connectSessionExpired`, settled below as `expired`).
      await connectSessionService.completeAuthorization(key)
    } catch (err) {
      return await this.settleFailedExchange(key, err)
    }

    try {
      // `integrationFacebookAdsService.upsert` audits through the ALS actor,
      // which this raw OAuth route never populates.
      await withAuditContext(
        {
          userId,
          workspaceId: session.workspaceId,
          ipAddress: request.ipAddress,
          userAgent: request.userAgent,
        },
        () =>
          store({
            ...exchanged,
            workspaceId: session.workspaceId,
            userId,
          }),
      )
    } catch (err) {
      logger.error({ err, sessionId: session.id }, "Ads connect store failed")
      // The session already completed, so it must not read as a success.
      await connectSessionService.fail({
        ...key,
        errorCode: INTERNAL_ERROR.errorCode,
        statuses: ["completed"],
      })
      return INTERNAL_ERROR.queryCode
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
    if (isGraphTransportError(cause) && !isCodeConsumed) {
      logger.warn(
        { err, sessionId: key.id },
        "Ads connect exchange hit a retryable provider error — left active for retry",
      )
      await connectSessionService.releaseAuthorization(key)
      return "provider_unavailable"
    }
    let failure = INTERNAL_ERROR
    if (isGraphTransportError(cause)) {
      failure = UNAVAILABLE_AFTER_CODE
    } else if (cause instanceof FacebookAdsException) {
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
