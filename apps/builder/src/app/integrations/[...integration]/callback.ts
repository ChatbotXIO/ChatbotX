import {
  appointmentExternalCalendarService,
  hasWorkspaceAccess,
  instagramIntegrationService,
  integrationService,
  integrationThreadsService,
  platformCredentialService,
  templateInstallIntentService,
  userService,
  workspaceService,
} from "@chatbotx.io/business"
import {
  ADS_CONNECTION_TARGET_BY_PROVIDER,
  isAdsConnectionAllowed,
} from "@chatbotx.io/business/ads-analytics/network-visibility"
import { isAdsConnectSession } from "@chatbotx.io/business/ads-connect"
import { auditService, withAuditContext } from "@chatbotx.io/business/audit"
import { connectSessionService } from "@chatbotx.io/business/connect-session"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  CONNECTION_REGISTRY,
  connectionService,
  failSession,
} from "@chatbotx.io/connections"
import {
  type IntegrationType,
  socialProviders,
} from "@chatbotx.io/database/partials"
import type { ConnectSessionModel } from "@chatbotx.io/database/types"
import {
  exchangeCodeForToken as exchangeInstagramCode,
  exchangeUnifiedCodeForToken as exchangeUnifiedInstagramCode,
  type InstagramAuthValue,
  resolveInstagramReconnectApp,
} from "@chatbotx.io/integration-instagram"
import { exchangeCodeForToken as exchangeInstagramFacebookCode } from "@chatbotx.io/integration-instagram-facebook"
import {
  buildThreadsAuthValue,
  exchangeCodeForToken as exchangeThreadsCode,
  getThreadsProfile,
} from "@chatbotx.io/integration-threads"
import { TiktokMissingScopesError } from "@chatbotx.io/integration-tiktok"
import type { AuthValue, Oauth2AuthValue } from "@chatbotx.io/sdk"
import { getPublicUrlFromRequest, zodBigintAsString } from "@chatbotx.io/utils"
import {
  appendConnectError,
  browserMismatchPath,
  type ConnectErrorQueryCode,
  connectFailureCauseOf,
} from "@chatbotx.io/utils/connection"
import { notFound, redirect } from "next/navigation"
import type { NextRequest } from "next/server"
import { normalizeError } from "universal-error-normalizer"
import { z } from "zod"
import {
  resolveOAuthCredential,
  sessionInstagramLoginType,
} from "@/features/connections/lib/resolve-connect-credential"
import { exchangeAndVerifyGoogleCalendar } from "@/features/external-calendars/lib/google-calendar-provider"
import { enableLeadgenForWorkspacePages } from "@/features/facebook-lead-ad-automation/lib/pages"
import {
  reconnectInstagramFacebookHandler,
  reconnectInstagramHandler,
} from "@/features/integration-instagram/actions/reconnect-callback"
import { recordLeadConnectorConnectAudit } from "@/features/integration-lead-connector/lib/record-connect-audit"
import { reconnectMessengerHandler } from "@/features/integration-messenger/actions/reconnect-callback"
import { reconnectThreadsHandler } from "@/features/integration-threads/actions/reconnect-callback"
import { connectTiktokHandler } from "@/features/integration-tiktok/actions/connect.action"
import { connectZaloHandler } from "@/features/integration-zalo/actions/connect-zalo.action"
import { reconnectZaloHandler } from "@/features/integration-zalo/actions/reconnect-callback"
import {
  buildCapiBatchRedirectUrl,
  buildCapiConnectRedirectUrl,
  CAPI_OAUTH_CHANNELS,
  type CapiBatchOutcome,
  type CapiConnectResult,
} from "@/features/meta-conversions/lib/capi-connect-result"
import {
  buildSocialConnectRedirectUrl,
  socialConnectFailure,
} from "@/features/social-accounts/lib/social-connect-result"
import { integrations } from "@/integration"
import { isWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { getCurrentUser, getCurrentUserId } from "@/lib/auth/utils"
import {
  appendRedirectSearchParams,
  buildChannelErrorRedirectUrl,
  buildReconnectRedirectUrl,
  type ChannelConnectError,
} from "@/lib/channel-reconnect"
import { readConnectSessionBindingSecret } from "@/lib/connect-session-browser-binding"
import { logger } from "@/lib/log"
import { resolveRelayTarget, sanitizeReferer } from "@/lib/oauth-referer"
import {
  CONNECT_SESSION_STATE_PATTERN,
  decodeOAuthState,
} from "@/lib/oauth-state"
import {
  consumeOAuthNonce,
  type OAuthBoundField,
} from "@/lib/oauth-state-nonce"
import { resolveOwnerForWorkspace } from "@/lib/platform-credential-owner"
import { buildProviderCallbackUrl } from "@/lib/provider-origin"
import { getGuestClientIp } from "@/lib/rate-limit/guest-rate-limit"
import {
  createChannelPath,
  createFirstWorkspace,
} from "@/lib/workspace/create-first-workspace"
import { completeAdsConnectCallback } from "./callback-ads"
import {
  buildCommentHelperRedirectUrl,
  completeCommentHelperConnect,
  completeCommentHelperInvite,
} from "./callback-comment-helper"
import { completeMetaCapiConnect } from "./callback-meta-capi"
import {
  connectsSingleAccount,
  endedSessionErrorCode,
  unnamedRejectionErrorCode,
} from "./callback-single-account"
import {
  completeSocialAccountConnect,
  isOwnSocialAccountCallback,
  type SocialConnectOutcome,
} from "./callback-social-account"
import {
  storeMarketingMessagesConnection,
  storeMetaCatalogConnection,
} from "./callback-stores"
import { completeTiktokAdsConnectCallback } from "./callback-tiktok-ads"

const stateValidationSchema = z.object({
  workspaceId: zodBigintAsString().optional(),
  referer: z.url(),
  // Lead Ads and the other Meta grants reuse the Messenger OAuth callback (the
  // only redirect_uri registered with the Facebook app); the connect action
  // sets this flag so the Messenger branch dispatches to the right
  // token-storage / webhook-subscription logic instead of the page picker.
  // `facebookAds` / `messagingAds` are retired: Ads connects run on a
  // `ConnectSession` (`callback-ads.ts`), so no callback route accepts them
  // any more (`FLOW_CALLBACK_ROUTES`).
  flow: z
    .enum([
      "facebookAds",
      "facebookLeadAds",
      "metaCatalog",
      "messagingAds",
      "facebookMarketingMessages",
      "metaCapi",
      "socialAccount",
      "facebookCommentHelper",
      "facebookCommentHelperInvite",
    ])
    .optional(),
  // Set by the channel "Reconnect" buttons: the callback refreshes the tokens
  // of this existing integration row (matched against its stored page/account
  // identity) instead of running the connect/page-select flow.
  reconnectIntegrationId: zodBigintAsString().optional(),
  // `flow: "metaCapi"` only — the dedicated Conversions API connect of one
  // integration (none: a batch); re-validated before any token is stored — see
  // `completeMetaCapiConnect`.
  // `flow: "socialAccount"` only — the publishing connect of one network; see
  // `completeSocialAccountConnect`.
  // Every id here is bound to the nonce (`OAuthBoundState`), checked by
  // `handleCallback` before anything runs.
  socialProvider: socialProviders.optional(),
  capiChannel: z.enum(CAPI_OAUTH_CHANNELS).optional(),
  capiIntegrationId: zodBigintAsString().optional(),
  // Every start sends one (`withOAuthNonce`); a state without it is not ours.
  nonce: z.string().min(1),
  // `flow: "facebookCommentHelper"` only — the Messenger channel a helper
  // account is being added to. Re-validated against the workspace in
  // `completeCommentHelperConnect`.
  helperChannelId: zodBigintAsString().optional(),
  // `flow: "facebookCommentHelperInvite"` only — the invite link being used.
  // Looked up again and re-checked in `completeCommentHelperInvite`.
  helperInviteId: zodBigintAsString().optional(),
})

/**
 * The state fields the nonce does not bind: `referer` is sanitized before use
 * and `nonce` is the binding itself. Every other field must be in
 * `OAUTH_BOUND_STATE_FIELDS`: a field that is neither (or a bound field this
 * schema lacks) fails `check-types` here, so a new field is bound by default.
 */
type UnboundStateField = "referer" | "nonce"
type StateField = keyof z.infer<typeof stateValidationSchema>
const _everyStateFieldIsBoundOrExcluded: [
  Exclude<StateField, OAuthBoundField | UnboundStateField>,
  Exclude<OAuthBoundField, StateField>,
] extends [never, never]
  ? true
  : never = true

type StateFlow = NonNullable<z.infer<typeof stateValidationSchema>["flow"]>

/**
 * The callback routes each `flow` is started for. A state naming a flow at any
 * other route is forged and stops before anything else: no branch of another
 * route may run a flow it does not handle.
 */
const FLOW_CALLBACK_ROUTES: Record<StateFlow, readonly IntegrationType[]> = {
  facebookAds: [],
  messagingAds: [],
  facebookLeadAds: ["messenger"],
  metaCatalog: ["messenger"],
  facebookMarketingMessages: ["messenger"],
  metaCapi: ["messenger", "instagramFacebook"],
  socialAccount: ["tiktok"],
  facebookCommentHelper: ["messenger"],
  facebookCommentHelperInvite: ["messenger"],
}

/** A refused flow whose page reads an outcome of its own; any other flow returns to the page it started on. */
const UNBOUND_FLOW_REDIRECT: Partial<
  Record<StateFlow, (safeReferer: string) => string>
> = {
  metaCapi: (safeReferer) =>
    buildCapiConnectRedirectUrl(safeReferer, {
      status: "error",
      reason: "sessionExpired",
    }),
  socialAccount: (safeReferer) =>
    buildSocialConnectRedirectUrl(
      safeReferer,
      socialConnectFailure("sessionExpired"),
    ),
  facebookCommentHelper: (safeReferer) =>
    buildCommentHelperRedirectUrl(safeReferer, "sessionExpired"),
  facebookCommentHelperInvite: (safeReferer) =>
    buildCommentHelperRedirectUrl(safeReferer, "sessionExpired"),
}

/** A refused connect whose page reads an outcome param other than the create-channel error. */
const UNBOUND_CONNECT_REDIRECT: Partial<
  Record<IntegrationType, (safeReferer: string) => string>
> = {
  googleCalendar: (safeReferer) =>
    appendRedirectSearchParams(safeReferer, {
      externalCalendarConnect: "error",
    }),
  googleSheets: (safeReferer) => safeReferer,
}

/**
 * Where a callback the browser did not start (or no longer may finish) lands,
 * on that flow's own error page: a failed reconnect; the flow's outcome page,
 * else the page it started on; Google's outcome param; else the create-channel
 * page with the expired-session message (Threads, Zalo, TikTok connects).
 */
const unboundCallbackRedirect = (
  integrationType: IntegrationType,
  state: {
    flow?: StateFlow
    reconnectIntegrationId?: string
    workspaceId?: string
  },
  safeReferer: string,
): string => {
  if (state.reconnectIntegrationId) {
    return buildReconnectRedirectUrl(safeReferer, {
      status: "error",
      reason: "failed",
    })
  }
  if (state.flow) {
    return UNBOUND_FLOW_REDIRECT[state.flow]?.(safeReferer) ?? safeReferer
  }
  return (
    UNBOUND_CONNECT_REDIRECT[integrationType]?.(safeReferer) ??
    createChannelPath({
      error: "sessionExpired",
      workspaceId: state.workspaceId,
    })
  )
}

/**
 * The channels settings page of `workspaceId` for `channel`, on the origin of
 * the sanitized referer so a branded domain is kept. A relative referer (the
 * sanitizer's fallback) yields a relative path.
 */
const channelSettingsUrlOnReferer = (
  safeReferer: string,
  workspaceId: string,
  channel: string,
): string => {
  const path = `/space/${workspaceId}/settings/channels?channel=${channel}`
  return URL.canParse(safeReferer)
    ? new URL(path, safeReferer).toString()
    : path
}

/**
 * The toast a refused TikTok connect relays back, or `null` for an error that
 * is a real failure. `connectionAlreadyConnected` is the same refusal as
 * `channelDuplicated`, raised by `IntegrationTiktok_openId_key` when a
 * concurrent connect slips past the duplicate check.
 */
const tiktokConnectErrorOf = (error: unknown): ChannelConnectError | null => {
  if (!(error instanceof ChatbotXException)) {
    return null
  }
  switch (error.code) {
    case "channelDuplicated":
    case "connectionAlreadyConnected":
      return "duplicated"
    case "channelLimitReached":
      return "channelLimitReached"
    default:
      return null
  }
}

const redirectWithMetaCapiOutcome = (
  outcome: CapiConnectResult | CapiBatchOutcome | "notFound",
  safeReferer: string,
) => {
  if (outcome === "notFound") {
    return notFound()
  }
  return redirect(
    outcome.status === "batch"
      ? buildCapiBatchRedirectUrl(safeReferer, outcome)
      : buildCapiConnectRedirectUrl(safeReferer, outcome),
  )
}

const redirectWithSocialConnectOutcome = (
  outcome: SocialConnectOutcome,
  safeReferer: string,
) =>
  outcome.notFound
    ? notFound()
    : redirect(buildSocialConnectRedirectUrl(safeReferer, outcome.result))

type ConnectCallbackOutcome =
  | { kind: "redirect"; target: string }
  | { kind: "notFound" }

const redirectTo = (target: string): ConnectCallbackOutcome => ({
  kind: "redirect",
  target,
})

const NOT_FOUND_OUTCOME: ConnectCallbackOutcome = { kind: "notFound" }

/**
 * `session.returnUrl` is always application-relative (`ConnectSession
 * .returnUrl` is validated by `validateReturnUrl`, which rejects an
 * absolute value) — resolve it against this callback's own public origin
 * before handing it to `sanitizeReferer` (which only accepts absolute
 * URLs). The callback always lands on the correct host for the session:
 * `buildProviderCallbackUrl` built the registered `redirect_uri` on the
 * tenant's custom domain for a tenant-owned credential, else the broker —
 * the same origin the connect flow started on.
 */
const resolveReturnUrl = async (
  session: ConnectSessionModel,
  url: URL,
): Promise<string> =>
  session.returnUrl
    ? await sanitizeReferer(new URL(session.returnUrl, url.origin).toString())
    : `/connect/${session.id}`

/**
 * Dispatches an OAuth callback whose `state` is a raw `"{sessionId}.{nonce}"`
 * string — the Connection-domain `ConnectSession` flow (`POST
 * /v1/connections`, `POST /v1/connections/{id}/reconnect`, and the builder
 * pickers once converted). Unlike the legacy JSON-state flow below, this
 * path needs no builder session cookie and no authenticated user (a
 * browser-bound session needs only its own `cbx_cs_<id>` cookie, checked in
 * `runConnectSessionCallback`): every
 * fact it needs (`workspaceId`, `provider`, `platformOwnerId`, `returnUrl`)
 * lives on the `ConnectSession` row itself, resolved once at `startSession`
 * time. It still relays back to `session.originHost` before touching the
 * session (see below) — same as the legacy flow — because the nonce must
 * only ever be consumed on the host where the person's browser session
 * cookie lives. The provider's `redirect_uri`, however, is resolved from
 * the credential (`buildProviderCallbackUrl`, see below), not from
 * `originHost` or this request's host: an inherited platform credential
 * still redirects to the broker even when `originHost` is a reseller's
 * custom domain. The completion page (`/connect/{id}`) does not require a
 * signed-in builder session either.
 *
 * Once the session is resolved nothing may surface as a raw 500: any
 * unexpected throw fails the session best-effort and redirects back with
 * `?connect_error=internal_error`, so the person always sees an error.
 */
const handleConnectSessionCallback = async (
  url: URL,
  rawState: string,
  integrationType: IntegrationType,
  headers: Headers,
) => {
  const [sessionId, nonce] = rawState.split(".")
  if (!(sessionId && nonce)) {
    return notFound()
  }

  const session = await connectSessionService.findByNonce(nonce)
  if (!session || session.id !== sessionId) {
    logger.debug({ sessionId }, "connect session state could not be verified")
    return notFound()
  }
  if (session.provider !== integrationType) {
    logger.debug(
      { sessionId, provider: session.provider, integrationType },
      "connect session state does not match this callback route's provider",
    )
    return notFound()
  }

  // Verified before the mutating catch below: a throw here (e.g. a custom
  // domain lookup) has not proven this is the starting browser, so it must
  // not fail the session or send anyone to the starter's `returnUrl`.
  let browserGate: ConnectCallbackOutcome | undefined
  try {
    browserGate = await gateConnectSessionBrowser({ url, session })
  } catch (err) {
    logger.error(
      { err, sessionId: session.id, provider: session.provider },
      "connect session browser could not be verified",
    )
    return redirect(
      appendConnectError(`/connect/${session.id}`, "internal_error"),
    )
  }
  if (browserGate) {
    return browserGate.kind === "notFound"
      ? notFound()
      : redirect(browserGate.target)
  }

  let outcome: ConnectCallbackOutcome
  try {
    outcome = await runConnectSessionCallback({
      url,
      session,
      nonce,
      headers,
    })
  } catch (err) {
    logger.error(
      { err, sessionId: session.id, provider: session.provider },
      "connect session callback failed unexpectedly",
    )
    await failSession(session, "internal_error")
    let returnUrl = `/connect/${session.id}`
    try {
      returnUrl = await resolveReturnUrl(session, url)
    } catch (resolveErr) {
      logger.warn(
        { err: resolveErr, sessionId: session.id },
        "connect session return URL could not be resolved — using the completion page",
      )
    }
    outcome = redirectTo(appendConnectError(returnUrl, "internal_error"))
  }
  return outcome.kind === "notFound" ? notFound() : redirect(outcome.target)
}

/**
 * The `connect_error` code for a non-retryable, non-replay failure. A provider
 * cause (e.g. a Google developer-token problem) and the "no accounts" outcome
 * are named explicitly; a provider rejection with no recognised cause is left
 * to the session's own stored code (`undefined`); everything else is an
 * unexpected fault.
 */
const unexpectedConnectErrorCode = (
  err: unknown,
): ConnectErrorQueryCode | undefined => {
  const cause = connectFailureCauseOf(err)
  if (cause) {
    return cause
  }
  if (
    err instanceof ChatbotXException &&
    err.code === "connectionNoCandidates"
  ) {
    return "no_candidates"
  }
  // The provider rejected the grant without a recognised cause: the
  // connections layer already stored the precise code (`exchange_failed` or
  // `provider_error`) on the session, which the page reads via `?session=`.
  if (
    err instanceof ChatbotXException &&
    err.code === "connectionCredentialsRejected"
  ) {
    return
  }
  return "internal_error"
}

/** Our own configuration is missing: only a page without a session reader is told. */
const misconfiguredOutcome = (
  session: ConnectSessionModel,
  returnUrl: string,
): ConnectCallbackOutcome =>
  connectsSingleAccount(session)
    ? redirectTo(appendConnectError(returnUrl, "internal_error"))
    : NOT_FOUND_OUTCOME

/**
 * Whether this browser is signed in as the person who started the session.
 * A browser-bound session was already matched to its starting browser; an
 * unbound one (public API) can be finished by anyone who received the
 * provider's dialog URL. Either way only the starter's own consent may become
 * their reusable saved grant. A connect-link session has no
 * such user (its `actorUserId` is the agency that issued the link).
 */
const isSessionActorSignedIn = async (
  session: Pick<ConnectSessionModel, "actorUserId" | "connectLinkId">,
): Promise<boolean> =>
  !session.connectLinkId &&
  !!session.actorUserId &&
  (await getCurrentUserId()) === session.actorUserId

/**
 * Relays the callback back to the host the flow started on and, for a bound
 * session, checks it is the starting browser. `undefined`: this request may
 * proceed; anything else is the final response.
 */
const gateConnectSessionBrowser = async ({
  url,
  session,
}: {
  url: URL
  session: ConnectSessionModel
}): Promise<ConnectCallbackOutcome | undefined> => {
  // Mirrors the legacy flow's relay (see `handleCallback` below): OAuth
  // `redirect_uri`s are pinned per-credential (broker host for an inherited
  // platform credential, the reseller's own custom domain for a
  // tenant-owned one) and can differ from the host the connect flow
  // actually started on — e.g. a reseller browsing the platform host
  // authorizes through their own app, whose registered redirect_uri is
  // their custom domain. Relay back to `originHost` (captured at
  // `startSession` time) before touching the session at all, so the nonce
  // is only consumed once, on the host where the user's session cookie
  // lives. `resolveRelayTarget` is loop-safe (no-ops once already on the
  // target host) and validates `originHost` against the same broker/
  // builder/custom-domain allow-list as the legacy path.
  if (session.originHost) {
    const relayTarget = await resolveRelayTarget(
      url,
      `https://${session.originHost}`,
    )
    if (relayTarget) {
      return redirectTo(relayTarget)
    }
  }

  // A bound session only completes in the browser that started it. Checked
  // before everything after it, so a copied provider URL can neither fail the
  // session (`?error=`), exchange a code, nor reach an ads dispatch. A
  // mismatch burns a still-pending session (the copied provider code must not
  // stay usable) and never returns to `session.returnUrl`, which belongs to
  // the starter.
  const bindingSecret = await readConnectSessionBindingSecret(session.id)
  if (
    !(await connectSessionService.browserMayComplete(session, bindingSecret))
  ) {
    logger.warn(
      {
        sessionId: session.id,
        provider: session.provider,
        hadCookie: !!bindingSecret,
      },
      "connect session callback came from a different browser than the one that started it",
    )
    try {
      await failSession(session, "state_mismatch", ["pending"])
    } catch (failErr) {
      logger.warn(
        { err: failErr, sessionId: session.id },
        "connect session could not be failed after a browser mismatch",
      )
    }
    return redirectTo(browserMismatchPath(session.id))
  }
  return
}

const runConnectSessionCallback = async ({
  url,
  session,
  nonce,
  headers,
}: {
  url: URL
  session: ConnectSessionModel
  nonce: string
  headers: Headers
}): Promise<ConnectCallbackOutcome> => {
  const returnUrl = await resolveReturnUrl(session, url)

  // Facebook/Google/Zalo/TikTok all return ?error=... when the user cancels
  // the OAuth dialog — no code exchange to attempt. Only `access_denied` is
  // an actual user cancellation; every other provider error value (e.g.
  // `server_error`, `temporarily_unavailable`, `invalid_scope`) is a
  // provider-side failure, not a denial, and must not be reported as one.
  const oauthError = url.searchParams.get("error")
  if (oauthError) {
    // Restricted to `pending`: a replayed/edited `?error=` on a session
    // that already advanced (e.g. to `awaiting_selection`) must not
    // terminalize the in-flight session out from under the request that's
    // actually progressing it.
    const failure =
      oauthError === "access_denied" ? "provider_denied" : "provider_error"
    await failSession(session, failure, ["pending"])
    // These return pages have no `?session=` to read the failure from, so they
    // are told through `?connect_error=`.
    return redirectTo(
      isAdsConnectSession(session) || connectsSingleAccount(session)
        ? appendConnectError(returnUrl, failure)
        : returnUrl,
    )
  }

  // Ads connects store a token on an Ads row instead of a `Connection`, so
  // they never reach the generic `connectionService.completeAuthorization`.
  if (isAdsConnectSession(session)) {
    const code = url.searchParams.get("code") ?? ""
    if (session.purpose === "tiktok_ads") {
      return redirectTo(
        await completeTiktokAdsConnectCallback({
          session,
          returnUrl,
          // TikTok documents `auth_code`; `code` is only a fallback.
          authCode: url.searchParams.get("auth_code") ?? code,
          headers,
        }),
      )
    }
    return redirectTo(
      await completeAdsConnectCallback({ session, returnUrl, code, headers }),
    )
  }

  // Checked again at the callback: an ad network the tenant hid while the person was at the
  // provider gets no new connection (a reconnect of the existing one stays allowed).
  const adsConnectionTarget =
    ADS_CONNECTION_TARGET_BY_PROVIDER[session.provider]
  if (
    adsConnectionTarget &&
    !(await isAdsConnectionAllowed({
      workspaceId: session.workspaceId,
      target: adsConnectionTarget,
    }))
  ) {
    await failSession(session, "state_mismatch", ["pending"])
    return redirectTo(appendConnectError(returnUrl, "permission_denied"))
  }

  const adapter = CONNECTION_REGISTRY[session.provider]
  if (!(adapter?.credentialType && session.platformOwnerId)) {
    logger.error(
      { sessionId: session.id, provider: session.provider },
      "connect session provider is not OAuth-configured",
    )
    // Without this, the session stays `awaiting_selection`/`authorized`
    // until its TTL lapses and the completion page polls the whole time —
    // a server-side misconfiguration, not a recoverable state.
    await failSession(session, "internal_error", ["pending"])
    return misconfiguredOutcome(session, returnUrl)
  }

  // Same helper the session's start route used, so the `redirect_uri` sent
  // to the token exchange is rebuilt from the credential exactly as it was
  // for `authorizeUrl` — never from this request's own origin, which is
  // `originHost` (not the registered broker/custom-domain host) once the
  // relay above has bounced the callback.
  const resolved = await resolveOAuthCredential({
    provider: session.provider,
    ownerId: session.platformOwnerId,
    instagramLoginType: sessionInstagramLoginType(session),
  })
  if (!resolved) {
    logger.error(
      { sessionId: session.id, provider: session.provider },
      "connect session platform credential missing",
    )
    await failSession(session, "internal_error", ["pending"])
    return misconfiguredOutcome(session, returnUrl)
  }

  const code = url.searchParams.get("code") ?? ""
  // Set when the callback ends in a failed or stalled connect so the page it
  // returns to can say so (the session row alone is not enough: a retryable
  // failure leaves it active, and a failure may carry a provider-specific cause).
  let connectErrorCode: ConnectErrorQueryCode | undefined
  // The session whose one account this very callback connected.
  let connectedSession: ConnectSessionModel | undefined

  try {
    const completed = await connectionService.completeAuthorization({
      sessionId: session.id,
      nonce,
      code,
      callbackUrl: resolved.callbackUrl,
      credential: resolved.credential,
      verifiedActor: await isSessionActorSignedIn(session),
    })

    // Finish any API/MCP connect immediately when the provider returned
    // exactly one selectable target. This preserves the one-step behavior of
    // legacy providers even when a new credential mode makes the provider
    // multi-account capable (Instagram Unified Login is the first example).
    // Multiple selectable targets still require the caller to choose through
    // the session targets operation. A builder-initiated session
    // (`actorUserId` set) always skips this because its picker page owns the
    // final `connectTargets` call and any per-row options.
    const selectableTargets = completed.targets.filter(
      (target) => target.selectable,
    )
    if (connectsSingleAccount(completed)) {
      const single = await connectionService.connectSingleAccount(completed)
      connectErrorCode = single.errorCode
      connectedSession = single.connected ? completed : undefined
    } else if (
      completed.status === "awaiting_selection" &&
      selectableTargets.length === 1 &&
      !completed.actorUserId
    ) {
      await connectionService.connectTargets({
        sessionId: completed.id,
        workspaceId: completed.workspaceId,
        targetIds: [selectableTargets[0].id],
      })
    }
  } catch (err) {
    // `completeAuthorization` already marks the session `failed` for its own
    // known error paths (exchange rejected, no candidates). A replayed/
    // double-fired callback (a duplicate request while the session is
    // still legitimately `pending`/`authorized`/`awaiting_selection`)
    // throws `connectionStateMismatch`/`connectSessionExpired` instead —
    // that's "nothing to do, this request is a no-op", not a failure, so
    // it must NOT call `fail()` and flip a still-active session to
    // `failed` out from under the request that's actually progressing it.
    const isBenignReplay =
      err instanceof ChatbotXException &&
      (err.code === "connectionStateMismatch" ||
        err.code === "connectSessionExpired")
    // A transient upstream/provider failure (`exchangeCode` 502/503) is
    // retryable — `completeAuthorization` already released the claim back
    // to `pending` for it (or, for a candidate-listing failure, left the
    // session at its still-active `authorized` status) before throwing
    // `connectionProviderUnavailable`, specifically so a later retry can
    // still complete the connect. Calling `fail()` here would terminalize
    // that already-reopened session out from under the retry it was just
    // reopened for.
    const isRetryable =
      err instanceof ChatbotXException &&
      err.code === "connectionProviderUnavailable"
    if (isBenignReplay) {
      logger.debug(
        { err, sessionId: session.id, provider: session.provider },
        "connect session completeAuthorization replay ignored",
      )
      connectErrorCode = await endedSessionErrorCode(session)
    } else if (isRetryable) {
      connectErrorCode = "provider_unavailable"
      logger.warn(
        { err, sessionId: session.id, provider: session.provider },
        "connect session completeAuthorization failed with a retryable provider error — left active for retry",
      )
    } else {
      // Every other error reaching here is genuinely unexpected — most
      // commonly the auto-connect step above (`connectTargets`) throwing
      // after a successful `completeAuthorization` — and is the only thing
      // that terminalizes the session in that case; without it the session
      // stayed `awaiting_selection` until its TTL lapsed, and the
      // completion page polled the whole time instead of showing a failure.
      // A DB blip inside `fail()` itself must not turn an already-failed
      // callback into a 500 — the person still needs to land back on
      // `returnUrl`, and the session just stays in its prior (non-terminal)
      // status until the nightly reconcile or a future webhook retry —
      // `failSession` (`@chatbotx.io/connections`) swallows that for us.
      logger.error(
        { err, sessionId: session.id, provider: session.provider },
        "connect session completeAuthorization failed",
      )
      await failSession(session, "internal_error")
      connectErrorCode =
        unexpectedConnectErrorCode(err) ?? unnamedRejectionErrorCode(session)
    }
  }

  if (connectedSession?.provider === "leadConnector") {
    await recordLeadConnectorConnectAudit(connectedSession, headers)
  }

  return redirectTo(
    connectErrorCode
      ? appendConnectError(returnUrl, connectErrorCode)
      : returnUrl,
  )
}

export const handleCallback = async (
  integrationType: IntegrationType,
  req: NextRequest,
) => {
  // TikTok Ads is not an SDK integration (no legacy JSON state): it is reached
  // only through its `ConnectSession` callback below.
  const isSessionOnly = integrationType === "tiktokAds"
  if (!(isSessionOnly || integrationType in integrations)) {
    return notFound()
  }

  // Parse state params to get workspace info
  const url = new URL(getPublicUrlFromRequest(req))
  const rawStateParam = url.searchParams.get("state") ?? ""

  // New Connection-domain sessions (`POST /v1/connections`, `POST
  // /v1/connections/{id}/reconnect`) carry a raw "{sessionId}.{nonce}"
  // state — never JSON/base64-encoded — dispatched here before the legacy
  // parse below, which would otherwise throw trying to decode/JSON.parse it.
  // Once every legacy JSON-state caller (builder pickers, lead-ads/
  // meta-catalog connect flows) moves onto sessions, this early branch
  // becomes the only path and the switch below can be deleted.
  if (CONNECT_SESSION_STATE_PATTERN.test(rawStateParam)) {
    return await handleConnectSessionCallback(
      url,
      rawStateParam,
      integrationType,
      req.headers,
    )
  }
  if (isSessionOnly) {
    return notFound()
  }

  let rawState: unknown
  try {
    rawState = decodeOAuthState(rawStateParam)
  } catch {
    logger.debug(
      { url: url.toString() },
      "state param is not valid base64/JSON",
    )
    return notFound()
  }
  const { data: stateParams } = stateValidationSchema.safeParse(rawState)
  if (!stateParams) {
    logger.debug({ url: url.toString() }, "state is not valid")
    return notFound()
  }

  // A flow is only valid at the routes that run it: anywhere else no branch
  // handles it, so it would fall into that route's plain connect.
  if (
    stateParams.flow &&
    !FLOW_CALLBACK_ROUTES[stateParams.flow].includes(integrationType)
  ) {
    logger.debug(
      { integrationType, flow: stateParams.flow },
      "OAuth state flow at a callback route that does not run it",
    )
    return notFound()
  }

  // A publishing-connect state is only valid at its own network's callback; at
  // any other (TikTok, Instagram through Facebook, a channel connect…) it must
  // not fall through into that channel's normal connect.
  if (
    stateParams.flow === "socialAccount" &&
    !isOwnSocialAccountCallback(integrationType, stateParams)
  ) {
    logger.debug(
      { integrationType, socialProvider: stateParams.socialProvider },
      "socialAccount state at a callback that is not its own",
    )
    return notFound()
  }

  // A reconnect — and a dedicated Conversions API connect — always targets an
  // integration inside an existing workspace; without a workspaceId the
  // create-workspace branch below would run.
  if (
    (stateParams.reconnectIntegrationId ||
      stateParams.flow === "metaCapi" ||
      stateParams.flow === "socialAccount" ||
      stateParams.flow === "facebookCommentHelper") &&
    !stateParams.workspaceId
  ) {
    logger.debug(
      { url: url.toString() },
      "reconnect state is missing workspaceId",
    )
    return notFound()
  }

  // White-label relay: the redirect_uri is pinned per-credential (broker for
  // inherited/platform, the reseller's own custom domain for a tenant-owned
  // one — see `lib/provider-origin.ts`), so the callback host can differ from
  // where the flow started. When it does, bounce the callback back to the
  // originating domain — where the user's session cookie lives — preserving
  // the original code + state. The re-entry runs on the originating host, so
  // this guard does not match again.
  const relayTarget = await resolveRelayTarget(url, stateParams.referer)
  if (relayTarget) {
    return redirect(relayTarget)
  }

  // The `state` is forgeable: an attacker could hand a signed-in victim their
  // own `code` with a state naming the victim's workspace. So before anything
  // else (a cancel, a first workspace, any flow's code exchange) the round trip
  // must be the one this browser and user started at this route, for exactly
  // this state (every bound id, `OAuthBoundState`). A missing or different
  // nonce (also a state issued before the nonce existed) lands on that flow's
  // error page. Flows rely on this check; none repeats it.
  if (
    !(await consumeOAuthNonce(stateParams.nonce, integrationType, stateParams))
  ) {
    logger.info(
      { integrationType, workspaceId: stateParams.workspaceId },
      "OAuth callback without the matching nonce cookie",
    )
    return redirect(
      unboundCallbackRedirect(
        integrationType,
        stateParams,
        await sanitizeReferer(stateParams.referer),
      ),
    )
  }

  // Facebook returns ?error=access_denied when the user cancels
  if (url.searchParams.get("error")) {
    const cancelledBy = await getCurrentUser()
    if (cancelledBy) {
      await templateInstallIntentService.clear(cancelledBy.id)
    }
    const cancelReferer = await sanitizeReferer(stateParams.referer)
    // A cancelled reconnect must still surface a toast on the settings page,
    // like every other reconnect outcome.
    if (stateParams.reconnectIntegrationId) {
      return redirect(
        buildReconnectRedirectUrl(cancelReferer, {
          status: "error",
          reason: "cancelled",
        }),
      )
    }
    if (stateParams.flow === "metaCapi") {
      return redirect(
        buildCapiConnectRedirectUrl(cancelReferer, {
          status: "error",
          reason: "cancelled",
        }),
      )
    }
    if (stateParams.flow === "facebookCommentHelperInvite") {
      return redirect(buildCommentHelperRedirectUrl(cancelReferer, "cancelled"))
    }
    if (stateParams.flow === "socialAccount") {
      return redirect(
        buildSocialConnectRedirectUrl(
          cancelReferer,
          socialConnectFailure("cancelled"),
        ),
      )
    }

    // TikTok refuses the WHOLE authorize request with `error=invalid_scope`
    // when the account cannot grant the Business Messaging scopes — exactly
    // what a personal or Creator account hits, since TikTok only offers
    // messaging to Business accounts. The reconnect / CAPI / social flows have
    // returned above; a plain inbox connect would otherwise fall through to a
    // silent return, leaving the person on the settings page with no idea why.
    // Show the "switch to a Business account" toast instead (the `missingScopes`
    // copy spells out the steps). A real cancel (`access_denied`) is untouched.
    if (
      integrationType === "tiktok" &&
      url.searchParams.get("error") === "invalid_scope"
    ) {
      return redirect(
        buildChannelErrorRedirectUrl(cancelReferer, "missingScopes"),
      )
    }

    return redirect(cancelReferer)
  }

  // An invite-link login runs without a builder session (the invite is the
  // credential), so it is dispatched before the session check below.
  if (stateParams.flow === "facebookCommentHelperInvite") {
    if (integrationType !== "messenger") {
      return notFound()
    }
    const outcome = await completeCommentHelperInvite({
      state: stateParams,
      actorUserId: (await getCurrentUser())?.id,
      credentialConfig: async (inviteWorkspaceId) => {
        const inviteWorkspace = await workspaceService.findById({
          id: inviteWorkspaceId,
        })
        const credential = await platformCredentialService.resolveForOwner({
          ownerId: await resolveOwnerForWorkspace(inviteWorkspace),
          type: "messenger",
        })
        return credential
          ? {
              config: credential.config,
              callbackUrl: await buildProviderCallbackUrl(
                credential,
                "/integrations/messenger/callback",
              ),
            }
          : null
      },
      code: url.searchParams.get("code") ?? "",
      request: {
        ipAddress: getGuestClientIp(req.headers),
        userAgent: req.headers.get("user-agent") ?? undefined,
      },
    })
    return redirect(
      buildCommentHelperRedirectUrl(
        await sanitizeReferer(stateParams.referer),
        outcome,
      ),
    )
  }

  const user = await getCurrentUser()
  if (!user) {
    return notFound()
  }
  const userId = user.id

  const workspace = stateParams.workspaceId
    ? await workspaceService.findById({ id: stateParams.workspaceId })
    : await createFirstWorkspace(userId)

  if (
    stateParams.workspaceId &&
    !(await hasWorkspaceAccess({
      workspaceId: stateParams.workspaceId,
      user,
    }))
  ) {
    logger.info(
      { userId, workspaceId: stateParams.workspaceId },
      "user is not a member of workspace in OAuth callback",
    )
    return notFound()
  }

  const safeReferer = await sanitizeReferer(stateParams.referer)
  const code = url.searchParams.get("code") ?? ""

  // Resolved once and reused across every case below: a sub-account's
  // workspace must use its reseller's app, not fall through to the platform
  // default just because the sub-account itself owns no tenant.
  const platformOwnerId = await resolveOwnerForWorkspace(workspace)

  let authResult: AuthValue
  let googleSheetsAuth: Oauth2AuthValue | null = null
  switch (integrationType) {
    case "messenger": {
      const messengerCredential =
        await platformCredentialService.resolveForOwner({
          ownerId: platformOwnerId,
          type: "messenger",
        })
      if (!messengerCredential) {
        return notFound()
      }

      // Must match the redirect_uri used at authorize time — the tenant's
      // custom domain for a tenant-owned credential, else the broker.
      const callbackUrl = await buildProviderCallbackUrl(
        messengerCredential,
        "/integrations/messenger/callback",
      )

      if (stateParams.flow === "metaCatalog") {
        await storeMetaCatalogConnection({
          credentialConfig: messengerCredential.config,
          code,
          callbackUrl,
          workspaceId: workspace.id,
        })
        const setupUrl = new URL(safeReferer)
        setupUrl.searchParams.set("metaCatalog", "setup")
        return redirect(setupUrl.toString())
      }

      // Lead Ads re-auth: the grant just added `leads_retrieval` to the user↔app
      // permissions (so existing page tokens gain it). Subscribe eligible pages
      // to the `leadgen` webhook field, then return to the Lead Ads list — no
      // token is stored and the Messenger page-picker is skipped.
      if (stateParams.flow === "facebookLeadAds") {
        await enableLeadgenForWorkspacePages(workspace.id)
        return redirect(safeReferer)
      }

      // Marketing Messages grant. `withAuditContext` is required because this
      // raw OAuth route never populates the ALS actor context, so
      // `BaseService.audit()` would silently no-op.
      if (stateParams.flow === "facebookMarketingMessages") {
        await withAuditContext(
          {
            userId,
            workspaceId: workspace.id,
            ipAddress: getGuestClientIp(req.headers),
            userAgent: req.headers.get("user-agent") ?? undefined,
          },
          () =>
            storeMarketingMessagesConnection({
              credentialConfig: messengerCredential.config,
              code,
              callbackUrl,
              workspaceId: workspace.id,
            }),
        )
        return redirect(safeReferer)
      }

      // Dedicated Conversions API connect from the Conversions setup wizard: stores a separate
      // token and never touches the channel's own `auth`.
      if (stateParams.flow === "metaCapi") {
        return redirectWithMetaCapiOutcome(
          await completeMetaCapiConnect({
            channel: "messenger",
            state: stateParams,
            workspaceId: workspace.id,
            userId,
            credentialConfig: messengerCredential.config,
            callbackUrl,
            code,
            request: {
              ipAddress: getGuestClientIp(req.headers),
              userAgent: req.headers.get("user-agent") ?? undefined,
            },
          }),
          safeReferer,
        )
      }

      if (stateParams.flow === "facebookCommentHelper") {
        const outcome = await completeCommentHelperConnect({
          state: stateParams,
          workspaceId: workspace.id,
          userId,
          credentialConfig: messengerCredential.config,
          callbackUrl,
          code,
          request: {
            ipAddress: getGuestClientIp(req.headers),
            userAgent: req.headers.get("user-agent") ?? undefined,
          },
        })
        return outcome === "notFound"
          ? notFound()
          : redirect(buildCommentHelperRedirectUrl(safeReferer, outcome))
      }

      if (stateParams.reconnectIntegrationId) {
        const result = await reconnectMessengerHandler({
          credentialConfig: messengerCredential.config,
          workspaceId: workspace.id,
          integrationId: stateParams.reconnectIntegrationId,
          userId,
          code,
          callbackUrl,
        })
        if (result.status === "success") {
          await auditService.record({
            userId,
            workspaceId: workspace.id,
            action: "update",
            detail: "reconnected the Messenger channel",
            ipAddress: getGuestClientIp(req.headers),
            userAgent: req.headers.get("user-agent") ?? undefined,
          })
        }
        return redirect(buildReconnectRedirectUrl(safeReferer, result))
      }

      // A plain connect (no `flow`, no `reconnectIntegrationId`) never
      // reaches here anymore: `channels/create/messenger/route.ts` mints a
      // `ConnectSession` and its raw `"{sessionId}.{nonce}"` state is
      // dispatched by `handleConnectSessionCallback` before this legacy
      // switch ever runs. Every remaining caller of this callback sets one
      // of `stateParams.flow` or `reconnectIntegrationId`, both handled
      // above — this is a defensive fallback for a state that should be
      // unreachable, not a case a real request is expected to hit.
      logger.warn(
        { workspaceId: workspace.id, integrationType },
        "legacy messenger OAuth callback state matched no known flow",
      )
      return redirect(
        createChannelPath({
          error: "sessionExpired",
          workspaceId: stateParams.workspaceId,
        }),
      )
    }

    case "instagram": {
      const instagramCredential =
        await platformCredentialService.resolveForOwner({
          ownerId: platformOwnerId,
          type: "instagram",
        })
      if (!instagramCredential) {
        return notFound()
      }

      // Must match the redirect_uri used at authorize time — the tenant's
      // custom domain for a tenant-owned credential, else the broker.
      const callbackUrl = await buildProviderCallbackUrl(
        instagramCredential,
        "/integrations/instagram/callback",
      )

      // Checked before exchanging the single-use `code`: a plain connect
      // never reaches here anymore (see the comment at the end of
      // `case "messenger"`), so bail out before burning the code on a
      // request that has no reconnect to apply it to.
      if (!stateParams.reconnectIntegrationId) {
        logger.warn(
          { workspaceId: workspace.id, integrationType },
          "legacy instagram OAuth callback state has no reconnectIntegrationId",
        )
        return redirect(
          createChannelPath({
            error: "sessionExpired",
            workspaceId: stateParams.workspaceId,
          }),
        )
      }

      // The same credential and row decided the authorize URL
      // (`reconnectInstagramAction`): Unified Login codes are exchanged on
      // graph.facebook.com, direct ones with the app that issued them — the
      // channel's own old Instagram app once the credential is a Meta app.
      const reconnectingIntegration =
        await instagramIntegrationService.findByIdForWorkspace({
          id: stateParams.reconnectIntegrationId,
          workspaceId: workspace.id,
        })
      const app = resolveInstagramReconnectApp({
        credential: instagramCredential.config,
        auth: reconnectingIntegration?.auth as InstagramAuthValue | undefined,
      })
      const appConfig = {
        ...instagramCredential.config,
        clientId: app.clientId,
        clientSecret: app.clientSecret,
      }
      const exchanged =
        app.loginType === "unified"
          ? {
              loginType: "unified" as const,
              grantedScopes: null,
              ...(await exchangeUnifiedInstagramCode(
                appConfig,
                code,
                callbackUrl,
              )),
            }
          : {
              loginType: "direct" as const,
              clientBusinessId: undefined,
              ...(await exchangeInstagramCode(appConfig, code, callbackUrl)),
            }

      const result = await reconnectInstagramHandler({
        credentialConfig: appConfig,
        workspaceId: workspace.id,
        integrationId: stateParams.reconnectIntegrationId,
        userId,
        userToken: exchanged.accessToken,
        grantedScopes: exchanged.grantedScopes,
        loginType: exchanged.loginType,
        clientBusinessId: exchanged.clientBusinessId,
      })
      if (result.status === "success") {
        await auditService.record({
          userId,
          workspaceId: workspace.id,
          action: "update",
          detail: "reconnected the Instagram channel",
          ipAddress: getGuestClientIp(req.headers),
          userAgent: req.headers.get("user-agent") ?? undefined,
        })
      }
      return redirect(buildReconnectRedirectUrl(safeReferer, result))
    }

    case "instagramFacebook": {
      const instagramFacebookCredential =
        await platformCredentialService.resolveForOwner({
          ownerId: platformOwnerId,
          type: "instagramFacebook",
        })
      if (!instagramFacebookCredential) {
        return notFound()
      }

      // Must match the redirect_uri used at authorize time — the tenant's
      // custom domain for a tenant-owned credential, else the broker.
      const callbackUrl = await buildProviderCallbackUrl(
        instagramFacebookCredential,
        "/integrations/instagram-facebook/callback",
      )

      // Dedicated Conversions API connect from the Conversions setup wizard: stores a separate
      // token and never touches the channel's own `auth`.
      if (stateParams.flow === "metaCapi") {
        return redirectWithMetaCapiOutcome(
          await completeMetaCapiConnect({
            channel: "instagram",
            state: stateParams,
            workspaceId: workspace.id,
            userId,
            credentialConfig: instagramFacebookCredential.config,
            callbackUrl,
            code,
            request: {
              ipAddress: getGuestClientIp(req.headers),
              userAgent: req.headers.get("user-agent") ?? undefined,
            },
          }),
          safeReferer,
        )
      }

      // Checked before exchanging the single-use `code`: a plain connect
      // never reaches here anymore (see the comment at the end of
      // `case "messenger"`), so bail out before burning the code on a
      // request that has no reconnect to apply it to.
      if (!stateParams.reconnectIntegrationId) {
        logger.warn(
          { workspaceId: workspace.id, integrationType },
          "legacy instagramFacebook OAuth callback state has no reconnectIntegrationId",
        )
        return redirect(
          createChannelPath({
            error: "sessionExpired",
            workspaceId: stateParams.workspaceId,
          }),
        )
      }

      const userToken = await exchangeInstagramFacebookCode(
        instagramFacebookCredential.config,
        code,
        callbackUrl,
      )
      const result = await reconnectInstagramFacebookHandler({
        credentialConfig: instagramFacebookCredential.config,
        workspaceId: workspace.id,
        integrationId: stateParams.reconnectIntegrationId,
        userId,
        userToken,
      })
      if (result.status === "success") {
        await auditService.record({
          userId,
          workspaceId: workspace.id,
          action: "update",
          detail: "reconnected the Instagram channel",
          ipAddress: getGuestClientIp(req.headers),
          userAgent: req.headers.get("user-agent") ?? undefined,
        })
      }
      return redirect(buildReconnectRedirectUrl(safeReferer, result))
    }

    case "threads": {
      const threadsCredential = await platformCredentialService.resolveForOwner(
        {
          ownerId: platformOwnerId,
          type: "threads",
        },
      )
      if (!threadsCredential) {
        return notFound()
      }

      // Must match the redirect_uri used at authorize time — the tenant's
      // custom domain for a tenant-owned credential, else the broker.
      const callbackUrl = await buildProviderCallbackUrl(
        threadsCredential,
        "/integrations/threads/callback",
      )

      // Started only by a super admin; rechecked before the code exchange.
      if (!(await isWorkspaceSuperAdmin(workspace.id))) {
        return redirect(
          unboundCallbackRedirect(integrationType, stateParams, safeReferer),
        )
      }

      const token = await exchangeThreadsCode(
        threadsCredential.config,
        code,
        callbackUrl,
      )

      if (stateParams.reconnectIntegrationId) {
        const result = await reconnectThreadsHandler({
          credentialConfig: threadsCredential.config,
          callbackUrl,
          workspaceId: workspace.id,
          integrationId: stateParams.reconnectIntegrationId,
          userId,
          accessToken: token.accessToken,
          expiresAt: token.expiresAt,
        })
        if (result.status === "success") {
          await auditService.record({
            userId,
            workspaceId: workspace.id,
            action: "update",
            detail: "reconnected the Threads channel",
            ipAddress: getGuestClientIp(req.headers),
            userAgent: req.headers.get("user-agent") ?? undefined,
          })
        }
        return redirect(buildReconnectRedirectUrl(safeReferer, result))
      }

      const profile = await getThreadsProfile(
        token.accessToken,
        threadsCredential.config.version,
      )
      const auth = buildThreadsAuthValue({
        clientId: threadsCredential.config.clientId,
        clientSecret: threadsCredential.config.clientSecret,
        redirectUrl: callbackUrl,
        version: threadsCredential.config.version,
        accessToken: token.accessToken,
        expiresAt: token.expiresAt,
        threadsUserId: profile.id,
        username: profile.username,
      })

      await userService.recordConnectionAuthorization({
        userId,
        provider: "threads",
        auth,
        phase: "authorizationObtained",
        workspaceId: workspace.id,
      })

      let threadsIntegrationId: string
      try {
        const integration = await integrationThreadsService.connect({
          workspaceId: workspace.id,
          ownerId: workspace.ownerId,
          auth,
          threadsUserId: profile.id,
          username: profile.username,
          name: profile.username,
        })
        threadsIntegrationId = integration.id
      } catch (error) {
        // The account is already connected — here or in another workspace
        // (`threadsUserId` is globally unique). Surface it as the standard
        // duplicated-channel toast instead of a 500 page. `redirect()` throws
        // NEXT_REDIRECT, so it must stay out of the `try` above.
        if (
          error instanceof ChatbotXException &&
          error.code === "channelDuplicated"
        ) {
          return redirect(
            buildChannelErrorRedirectUrl(safeReferer, "duplicated"),
          )
        }
        throw error
      }

      await auditService.record({
        userId,
        workspaceId: workspace.id,
        action: "connect",
        detail: `connected a new Threads channel (#${threadsIntegrationId})`,
        ipAddress: getGuestClientIp(req.headers),
        userAgent: req.headers.get("user-agent") ?? undefined,
      })

      return redirect(safeReferer)
    }

    case "tiktok": {
      // Publishing connect from the Posts page: its own TikTok app (Login Kit +
      // Content Posting API), resolved apart from the inbox app below.
      if (stateParams.flow === "socialAccount") {
        const publishingCredential =
          await platformCredentialService.resolveForOwner({
            ownerId: platformOwnerId,
            type: "tiktokPublishing",
          })
        if (!publishingCredential) {
          return notFound()
        }
        return redirectWithSocialConnectOutcome(
          await completeSocialAccountConnect({
            callbackUrl: await buildProviderCallbackUrl(
              publishingCredential,
              "/integrations/tiktok/callback",
            ),
            code,
            credentialConfig: publishingCredential.config,
            provider: "tiktok",
            request: {
              ipAddress: getGuestClientIp(req.headers),
              userAgent: req.headers.get("user-agent") ?? undefined,
            },
            state: stateParams,
            userId,
            workspaceId: workspace.id,
          }),
          safeReferer,
        )
      }
      const tiktokCredential = await platformCredentialService.resolveForOwner({
        ownerId: platformOwnerId,
        type: "tiktok",
      })
      if (!tiktokCredential) {
        return notFound()
      }

      // Must match the redirect_uri used at authorize time — the tenant's
      // custom domain for a tenant-owned credential, else the broker.
      const tiktokCallbackUrl = await buildProviderCallbackUrl(
        tiktokCredential,
        "/integrations/tiktok/callback",
      )

      // Where a refused connect lands. A connect started without a workspace
      // (`/channels/create`) carries the home page as its referer, and that
      // page has no `useChannelConnectError`, so the toast would never show:
      // send it to the channels settings of the workspace just created
      // instead, on the referer's own (possibly branded) origin.
      const tiktokErrorReferer = stateParams.workspaceId
        ? safeReferer
        : channelSettingsUrlOnReferer(safeReferer, workspace.id, "tiktok")

      // Started only by a super admin; rechecked before the code exchange.
      if (!(await isWorkspaceSuperAdmin(workspace.id))) {
        return redirect(
          unboundCallbackRedirect(integrationType, stateParams, safeReferer),
        )
      }

      try {
        await connectTiktokHandler({
          tiktokSettings: tiktokCredential.config,
          workspaceId: workspace.id,
          userId,
          req,
          redirectUrl: tiktokCallbackUrl,
        })
      } catch (error) {
        // TikTok's consent screen lets a permission be unticked, and a grant
        // without the Business Messaging scopes yields a channel that cannot
        // send. `callbackHandler` refuses it before anything is written;
        // relaying through `safeReferer` keeps the toast on the tenant's own
        // domain, which a fixed settings path would lose. `redirect()` throws
        // NEXT_REDIRECT, so it must stay out of the `try` above.
        if (error instanceof TiktokMissingScopesError) {
          // The toast tells the user to grant everything; only this line says
          // WHICH permission they withheld, which is the whole of a support
          // answer for "I accepted and it still refuses me".
          logger.warn(
            {
              err: error,
              workspaceId: workspace.id,
              missingScopes: error.missingScopes,
            },
            "Refused TikTok connect: required scopes were not granted",
          )
          return redirect(
            buildChannelErrorRedirectUrl(tiktokErrorReferer, "missingScopes"),
          )
        }
        // The account is held by another workspace, or the plan has no room
        // for another channel: an expected refusal, shown as a toast on the
        // referer rather than a 500 page. `connectTiktokHandler` logged the
        // workspace and openId.
        const connectError = tiktokConnectErrorOf(error)
        if (connectError) {
          return redirect(
            buildChannelErrorRedirectUrl(tiktokErrorReferer, connectError),
          )
        }
        throw error
      }

      return redirect(safeReferer)
    }

    case "zalo": {
      const zaloCredential = await platformCredentialService.resolveForOwner({
        ownerId: platformOwnerId,
        type: "zalo",
      })
      if (!zaloCredential) {
        return notFound()
      }

      // Must match the redirect_uri used at authorize time — the tenant's
      // custom domain for a tenant-owned credential, else the broker.
      const zaloRedirectUrl = await buildProviderCallbackUrl(
        zaloCredential,
        "/integrations/zalo/callback",
      )

      // Started only by a super admin; rechecked before the code exchange.
      if (!(await isWorkspaceSuperAdmin(workspace.id))) {
        return redirect(
          unboundCallbackRedirect(integrationType, stateParams, safeReferer),
        )
      }

      if (stateParams.reconnectIntegrationId) {
        const result = await reconnectZaloHandler({
          zaloSettings: zaloCredential.config,
          workspaceId: workspace.id,
          integrationId: stateParams.reconnectIntegrationId,
          userId,
          req,
          callbackUrl: zaloRedirectUrl,
        })
        if (result.status === "success") {
          await auditService.record({
            userId,
            workspaceId: workspace.id,
            action: "update",
            // Same wording/shape as the Messenger/Instagram reconnect calls
            // above: this is the OAuth-popup "Reconnect" button, not the
            // silent refresh_token-based flow that "refreshed the Zalo
            // channel permissions" (refresh-all-channel-tokens.action.ts,
            // refresh-zalo-tokens.ts) describes — keep those distinct.
            detail: "reconnected the Zalo channel",
            ipAddress: getGuestClientIp(req.headers),
            userAgent: req.headers.get("user-agent") ?? undefined,
          })
        }
        return redirect(buildReconnectRedirectUrl(safeReferer, result))
      }

      await connectZaloHandler({
        zaloSettings: zaloCredential.config,
        workspaceId: workspace.id,
        userId,
        req,
        redirectUrl: zaloRedirectUrl,
      })

      return redirect(safeReferer)
    }

    case "googleCalendar": {
      const googleCredential = await platformCredentialService.resolveForOwner({
        ownerId: platformOwnerId,
        type: "google",
      })
      if (!googleCredential) {
        return notFound()
      }

      // Must match the redirect_uri used at authorize time — the tenant's
      // custom domain for a tenant-owned credential, else the broker.
      const callbackUrl = await buildProviderCallbackUrl(
        googleCredential,
        "/integrations/google-calendar/callback",
      )
      let connectStatus: "success" | "error" = "success"
      try {
        const connection = await exchangeAndVerifyGoogleCalendar({
          credentialConfig: googleCredential.config,
          req,
          callbackUrl,
          workspaceId: workspace.id,
        })

        await userService.recordConnectionAuthorization({
          userId,
          provider: "googleCalendar",
          auth: connection.auth,
          phase: "authorizationObtained",
          workspaceId: workspace.id,
        })

        const integrationId =
          await appointmentExternalCalendarService.createGoogleFromOAuthCallback(
            {
              workspaceId: workspace.id,
              auth: connection.auth,
              providerCalendarId: connection.providerCalendarId,
              email: connection.email,
            },
          )

        try {
          await connectionService.attachIntegrationConnectionRow({
            workspaceId: workspace.id,
            provider: "googleCalendar",
            sourceId: connection.providerCalendarId,
            displayName: connection.email || "Google Calendar",
            integrationId,
            ownerId: workspace.ownerId,
            actorUserId: userId,
          })
        } catch (error) {
          logger.error(
            { err: normalizeError(error), workspaceId: workspace.id },
            "Failed to attach Google Calendar connection after OAuth callback",
          )
        }
      } catch (error) {
        logger.error(
          { err: normalizeError(error), workspaceId: workspace.id },
          "Failed to connect Google Calendar from OAuth callback",
        )
        connectStatus = "error"
      }

      const resultUrl = new URL(safeReferer)
      resultUrl.searchParams.set("externalCalendarConnect", connectStatus)

      return redirect(resultUrl.toString())
    }

    case "googleSheets": {
      const googleCredential = await platformCredentialService.resolveForOwner({
        ownerId: platformOwnerId,
        type: "google",
      })
      if (!googleCredential) {
        return notFound()
      }

      // Must match the redirect_uri used at authorize time — the tenant's
      // custom domain for a tenant-owned credential, else the broker. See
      // `connect.action.ts`.
      const callbackUrl = await buildProviderCallbackUrl(
        googleCredential,
        "/integrations/google-sheets/callback",
      )

      authResult = (await integrations.googleSheets.handleRequest?.({
        config: {
          ...googleCredential.config,
          redirectUrl: callbackUrl,
        },
        req,
      })) as unknown as Oauth2AuthValue
      googleSheetsAuth = authResult
      // Only an obtained authorization is recorded; an empty result falls
      // through to the `notFound()` guard below.
      if (authResult) {
        await userService.recordConnectionAuthorization({
          userId,
          provider: "googleSheets",
          auth: authResult,
          phase: "authorizationObtained",
          workspaceId: workspace.id,
        })
      }
      break
    }

    default:
      return notFound()
  }

  if (!authResult) {
    return notFound()
  }

  await integrationService.create({
    workspaceId: workspace.id,
    integrationType,
    ...(integrationType === "googleSheets" && googleSheetsAuth
      ? { googleSheetsAuth }
      : {}),
  })

  if (integrationType === "googleSheets") {
    await auditService.record({
      userId,
      workspaceId: workspace.id,
      action: "connect",
      detail: "connected a new Google Sheets integration",
      ipAddress: getGuestClientIp(req.headers),
      userAgent: req.headers.get("user-agent") ?? undefined,
    })
  }

  return redirect(safeReferer)
}
