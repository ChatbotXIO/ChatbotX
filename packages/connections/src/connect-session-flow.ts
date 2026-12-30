import { connectLinkService } from "@chatbotx.io/business/connect-link"
import { resolveIssuerPolicy } from "@chatbotx.io/business/connect-link/issuer-access"
import {
  type ConnectSessionActor,
  connectSessionService,
} from "@chatbotx.io/business/connect-session"
import { withFirstConnectWorkspace } from "@chatbotx.io/business/connect-session/first-workspace"
import {
  authExpiresAtOf,
  type ConnectionQuotaConsumption,
  connectionStateService,
  resolveForeignKey,
  resolveOwnerId,
  saveOrInsertSatellite,
  withQuotaCompensation,
} from "@chatbotx.io/business/connection"
import {
  ChatbotXException,
  connectionAlreadyConnectedException,
  connectionCredentialsRejectedException,
  connectionIdentityMismatchException,
  connectionNoCandidatesException,
  connectionNotConfiguredException,
  connectionNotOAuthException,
  connectionProviderUnavailableException,
  connectionStateMismatchException,
  connectSessionExpiredException,
  notFoundException,
  toPublicErrorMessage,
} from "@chatbotx.io/business/errors"
import {
  type RecordConnectionAuthorizationInput,
  userService,
} from "@chatbotx.io/business/user"
import type { WorkspaceQuotaConsumption } from "@chatbotx.io/business/workspace"
import { type DatabaseClient, db } from "@chatbotx.io/database/client"
import type {
  ConnectSessionErrorCode,
  ConnectSessionPurpose,
  IntegrationType,
} from "@chatbotx.io/database/partials"
import {
  connectionRepository,
  integrationInstagramRepository,
} from "@chatbotx.io/database/repositories"
import type {
  ConnectionModel,
  ConnectSessionModel,
} from "@chatbotx.io/database/types"
import { encryptUtils } from "@chatbotx.io/encryption"
import type {
  AuthValue,
  ConnectionCandidate,
  ConnectionCredential,
  ConnectionDescriptor,
  ConnectSessionNextAction,
} from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import { connectFailureCauseOf } from "@chatbotx.io/utils/connection"
import { failSession } from "./connect-targets"
import { activeConnectionScope } from "./connected-where"
import {
  isConnectOver,
  isSessionExpiredError,
  releaseFailedConnect,
} from "./failed-connect-release"
import {
  encryptedAuthorizationSchema,
  guardAuthWrite,
  providerFailureStatus,
  requestAdSyncDiscoveryAfterConnect,
  resolveAdapter,
  subscribeWebhookBestEffort,
  toConnectionProviderError,
} from "./internal"
import { logger } from "./logger"

/**
 * `oauth_redirect`/`oauth_popup` connect: creates a `ConnectSession`, then
 * builds the provider's `authorizeUrl` with `state = "{sessionId}.{nonce}"`
 * — the OAuth callback hub resolves the session from that `state` alone
 * (`ConnectSessionService.findByNonce`), before it has any other request
 * context. `credential`/`callbackUrl` are resolved by the app-layer caller
 * (tenant-aware platform credential + broker/custom-domain callback URL)
 * and passed in — this package cannot resolve them itself without
 * depending on `apps/builder`.
 */
type StartSessionTarget =
  | { workspaceId: string; createWorkspace?: never }
  | {
      workspaceId?: never
      /**
       * First-channel path only (mutually exclusive with `workspaceId`):
       * resolves-or-creates the user's workspace and inserts this session in
       * the SAME transaction. A failure anywhere in this call (session cap,
       * DB error) then rolls the just-created workspace back with it, instead
       * of leaving an empty orphan workspace behind when the connect attempt
       * never even reaches the provider — the app-layer caller supplies
       * this instead of a plain `workspaceId` precisely so the insert it does
       * (`workspaceService.create`) can run against this package's `tx`.
       */
      createWorkspace: (
        tx: DatabaseClient,
        quotaConsumption: WorkspaceQuotaConsumption,
      ) => Promise<{ id: string }>
    }

/**
 * Narrows the actor union to exactly the one field present. Neither
 * truthiness (an empty-string `actorUserId` is still type-`string`) nor the
 * `in` operator (both branches declare the `actorUserId` key — one as
 * `string`, the other as `?: never` — so `in` can't tell them apart) narrows
 * this union; a user-defined type guard does.
 */
const isUserActor = (
  actor: ConnectSessionActor,
): actor is { actorUserId: string; actorTokenId?: never } =>
  actor.actorUserId !== undefined

/**
 * Providers whose satellite row survives a disconnect (`onDisconnect:
 * "keep_row"`) and whose identity column is globally unique. Keep in step with
 * `CONNECTION_STORE_BINDINGS`.
 */
const KEEP_ROW_GLOBALLY_UNIQUE_PROVIDERS: ReadonlySet<string> = new Set([
  "telegram",
  "tiktok",
  "whatsapp",
  "line",
])

/**
 * `keep_row` channels leave their satellite row behind on disconnect, and its
 * identity column is unique across ALL workspaces. A connection in ANOTHER
 * workspace that is still in use (active, needs_reauth or paused) owns the
 * target: offering it would end in a unique violation reported as
 * "duplicated". A `disconnected` one does not: the connect releases its
 * leftover satellite (`releaseIdentityHeldByDisconnected`), so the account
 * can move to this workspace.
 */
const findSourceIdsHeldByOtherWorkspace = (
  connections: ConnectionModel[],
  workspaceId: string,
): Set<string> =>
  new Set(
    connections
      .filter(
        (connection) =>
          connection.workspaceId !== workspaceId &&
          connection.status !== "disconnected",
      )
      .map((connection) => connection.sourceId),
  )

export const actorRefOf = (actor: ConnectSessionActor): ConnectSessionActor =>
  isUserActor(actor)
    ? { actorUserId: actor.actorUserId }
    : { actorTokenId: actor.actorTokenId }

export const startSession = async (
  input: {
    provider: IntegrationType
    purpose: ConnectSessionPurpose
    credential: ConnectionCredential
    callbackUrl: string
    targetConnectionId?: string | null
    platformOwnerId?: string | null
    originHost?: string | null
    returnUrl?: string | null
    connectLinkId?: string | null
    /** See `ConnectSessionService.create`: set the returned secret as the browser's cookie. */
    bindToBrowser: boolean
  } & StartSessionTarget &
    ConnectSessionActor,
): Promise<{
  session: ConnectSessionModel
  nextAction: ConnectSessionNextAction
  browserBindingSecret: string | null
}> => {
  const adapter = resolveAdapter(input.provider)
  const authorizeUrl = adapter.provider.authorizeUrl
  if (!authorizeUrl) {
    throw connectionNotOAuthException(input.provider)
  }

  const sessionId = createId()
  const buildSessionInsertInput = (resolvedWorkspaceId: string) => ({
    id: sessionId,
    workspaceId: resolvedWorkspaceId,
    provider: input.provider,
    purpose: input.purpose,
    nextAction: (nonce: string) => {
      const url = authorizeUrl({
        credential: input.credential,
        callbackUrl: input.callbackUrl,
        state: `${sessionId}.${nonce}`,
      })
      return { type: "open_url" as const, url }
    },
    targetConnectionId: input.targetConnectionId,
    platformOwnerId: input.platformOwnerId,
    originHost: input.originHost,
    returnUrl: input.returnUrl,
    connectLinkId: input.connectLinkId,
    bindToBrowser: input.bindToBrowser,
    ...actorRefOf(input),
  })

  const verifyTargetOwnership = async (resolvedWorkspaceId: string) => {
    if (!input.targetConnectionId) {
      return
    }
    const target = await connectionRepository.findByIdForWorkspace({
      id: input.targetConnectionId,
      workspaceId: resolvedWorkspaceId,
    })
    if (!target) {
      throw notFoundException("Connection not found")
    }
  }

  let created: Awaited<ReturnType<typeof connectSessionService.create>>
  if (input.createWorkspace) {
    created = await withFirstConnectWorkspace(
      input.createWorkspace,
      async (workspace, tx) => {
        await verifyTargetOwnership(workspace.id)
        return await connectSessionService.create(
          buildSessionInsertInput(workspace.id),
          tx,
        )
      },
    )
  } else {
    await verifyTargetOwnership(input.workspaceId)
    created = await connectSessionService.create(
      buildSessionInsertInput(input.workspaceId),
    )
  }
  const { session, browserBindingSecret } = created
  if (!session.nextAction) {
    throw new Error(
      "Connect session was created without an authorization action",
    )
  }
  return { session, nextAction: session.nextAction, browserBindingSecret }
}

/**
 * Narrows a session to the reconnect shape `completeReconnect` requires —
 * `targetConnectionId` is only set for `purpose: "reconnect"` sessions.
 */
const isReconnectSession = (
  session: ConnectSessionModel,
): session is ConnectSessionModel & { targetConnectionId: string } =>
  session.purpose === "reconnect" && !!session.targetConnectionId

/** Runs the steps after an exchange, undoing the sign-in if they end it for good. */
const withFailedConnectRelease = async <T>(
  input: { session: ConnectSessionModel; auth: AuthValue },
  run: () => Promise<T>,
): Promise<T> => {
  try {
    return await run()
  } catch (err) {
    if (await isConnectOver(input.session, err)) {
      await releaseFailedConnect(input)
    }
    throw err
  }
}

/**
 * The stored code for a session that ran out before its result was saved. Only
 * a provider with no session reader needs it told apart; others keep
 * `internal_error`.
 */
const unsavedResultCode = (
  session: ConnectSessionModel,
  err: unknown,
): ConnectSessionErrorCode =>
  isSessionExpiredError(err) &&
  resolveAdapter(session.provider).provider.autoConnectSingle
    ? "expired"
    : "internal_error"

/**
 * OAuth callback exchange: resolves the session by its `state` nonce,
 * exchanges `code` for `auth`, lists connectable candidates, and persists
 * them as session targets — `attachAuthorization` always lands on
 * `awaiting_selection`; auto-completing a single-target/non-multi-account
 * provider is the caller's job (it has the `ConnectionProvider` in scope
 * to check `multiAccount` and can immediately follow with
 * `connectTargets`).
 */
export const completeAuthorization = async (input: {
  sessionId: string
  nonce: string
  code: string
  callbackUrl: string
  credential: ConnectionCredential
  /**
   * The browser finishing this callback is signed in as the session's actor.
   * Only a browser-bound session (its cookie already matched before reaching
   * here) can make that true: an unbound one (public API) can be finished by
   * anyone holding the dialog URL, so its grant is backed up but never reused,
   * whatever the caller says.
   */
  verifiedActor: boolean
}): Promise<ConnectSessionModel> => {
  const session = await connectSessionService.findByNonce(input.nonce)
  if (!session || session.id !== input.sessionId) {
    throw connectionStateMismatchException()
  }
  const adapter = resolveAdapter(session.provider)
  if (!adapter.provider.exchangeCode) {
    throw connectionNotOAuthException(session.provider)
  }
  if (session.status === "authorized" && session.encryptedAuth) {
    const auth = await encryptUtils.decryptObject(
      session.encryptedAuth,
      encryptedAuthorizationSchema,
      `connect-session:${session.id}:authorization`,
    )
    // Never recorded: this replay may be another person's browser (an
    // unbound session needs no cookie), so it must not overwrite the saved backup
    // with an unverified copy. A grant the first callback failed to save is
    // simply not reusable.
    return await withFailedConnectRelease(
      { session, auth },
      async () =>
        await listAndAttachCandidates(session, auth, {
          recordAuthorization: false,
          verifiedActor: false,
        }),
    )
  }
  if (session.status !== "pending") {
    throw connectSessionExpiredException(
      "This connect session is no longer active.",
    )
  }

  // OAuth providers consume authorization codes once. The compare-and-set
  // immediately before the exchange permits exactly one callback to use it.
  await connectSessionService.claimAuthorization({
    id: session.id,
    workspaceId: session.workspaceId,
  })

  let auth: AuthValue
  try {
    auth = await adapter.provider.exchangeCode({
      code: input.code,
      callbackUrl: input.callbackUrl,
      credential: input.credential,
      startedAt: session.createdAt,
    })
  } catch (err) {
    const providerError = toConnectionProviderError(err)
    const retryStatus = providerFailureStatus(providerError)
    logger.warn(
      { err: providerError, sessionId: session.id, provider: session.provider },
      "connection OAuth: authorization code exchange failed",
    )
    if (retryStatus) {
      await connectSessionService.releaseAuthorization({
        id: session.id,
        workspaceId: session.workspaceId,
      })
      throw connectionProviderUnavailableException(retryStatus)
    }
    await failSession(session, "exchange_failed", ["authorized"])
    const rejection = connectionCredentialsRejectedException(
      toPublicErrorMessage(
        providerError,
        "The provider rejected the authorization.",
      ),
    )
    // Same channel as the listing failure: a provider-specific reason (e.g. a
    // partial OAuth consent) rides on the exception into the redirect.
    const cause = connectFailureCauseOf(providerError)
    if (cause) {
      rejection.data = { cause }
    }
    throw rejection
  }

  const verifiedActor = input.verifiedActor && !!session.browserBindingHash

  if (isReconnectSession(session)) {
    return await withFailedConnectRelease(
      { session, auth },
      async () => await completeReconnect({ session, auth, verifiedActor }),
    )
  }

  let authorizedSession: ConnectSessionModel
  try {
    const encryptedAuth = await encryptUtils.encryptObject(
      auth,
      `connect-session:${session.id}:authorization`,
    )
    authorizedSession = await connectSessionService.storeAuthorization({
      id: session.id,
      workspaceId: session.workspaceId,
      encryptedAuth,
    })
  } catch (err) {
    await failSession(session, unsavedResultCode(session, err), ["authorized"])
    // Always over: only this request holds the exchanged authorization.
    await releaseFailedConnect({ session, auth })
    throw err
  }
  return await withFailedConnectRelease(
    { session, auth },
    async () =>
      await listAndAttachCandidates(authorizedSession, auth, {
        verifiedActor,
      }),
  )
}

/**
 * The fields every connect-session capture shares; the caller adds the phase
 * and any listing metadata. `userId` is null for a workspace API token actor
 * and for a connect-link session, which the service skips: a link's
 * `actorUserId` is the agency that issued it, while the OAuth grant belongs to
 * the customer who followed it, so it must never land in the issuer's
 * `User.connectionAuthorizations` (invariant 26).
 */
const sessionAuthorizationRecord = (
  session: ConnectSessionModel,
  auth: AuthValue,
  verifiedActor: boolean,
): Omit<RecordConnectionAuthorizationInput, "phase"> => ({
  verifiedActor,
  userId: session.connectLinkId ? null : session.actorUserId,
  provider: session.provider,
  auth,
  workspaceId: session.workspaceId,
  purpose: session.purpose,
  connectSessionId: session.id,
})

/**
 * Lists connectable candidates for an already-obtained `auth` and
 * persists them as the session's `awaiting_selection` targets. Split out
 * of `completeAuthorization` so a provider whose credential can be
 * satisfied without a fresh OAuth round trip — an already-granted
 * authorization's reuse (`tryReuseAuthorization`: the saved grant, then the
 * sign-in login when the provider declares one), which skips the OAuth dialog
 * when the token still passes the provider's check — can reach
 * `awaiting_selection` directly from an app-layer-constructed `auth`, without a
 * `code`/`nonce` to exchange.
 *
 * The auth is backed up to the user's saved grant unless
 * `recordAuthorization` is `false`: a caller re-listing the grant that is
 * already saved must not re-stamp it, or a slow listing would overwrite a
 * newer grant another tab saved meanwhile (the newer-wins guard compares
 * `capturedAt`). `verifiedActor` marks the saved entry as the signed-in
 * user's own consent, the only kind that is ever reused; the caller passes it
 * when its own browser session is the actor.
 */
export const listAndAttachCandidates = async (
  session: ConnectSessionModel,
  auth: AuthValue,
  options: { recordAuthorization?: boolean; verifiedActor: boolean },
): Promise<ConnectSessionModel> => {
  const shouldRecord = options.recordAuthorization !== false
  const { verifiedActor } = options
  const adapter = resolveAdapter(session.provider)

  let candidates: Awaited<
    ReturnType<NonNullable<typeof adapter.provider.listCandidates>>
  >
  try {
    candidates = adapter.provider.listCandidates
      ? await adapter.provider.listCandidates({ auth })
      : [{ ...adapter.provider.describe(auth), auth }]
  } catch (err) {
    const providerError = toConnectionProviderError(err)
    const retryStatus = providerFailureStatus(providerError)
    logger.warn(
      { err: providerError, sessionId: session.id, provider: session.provider },
      "connection OAuth: candidate listing failed",
    )
    // Backed up before `failSession`/the throw: the user did authorize, so the
    // auth is kept even though no account could be listed.
    if (shouldRecord) {
      await userService.recordConnectionAuthorization({
        ...sessionAuthorizationRecord(session, auth, verifiedActor),
        phase: "candidateListingFailed",
        connectSessionErrorCode: retryStatus ? null : "provider_error",
      })
    }
    if (retryStatus) {
      throw connectionProviderUnavailableException(retryStatus)
    }
    await failSession(session, "provider_error")
    const rejection = connectionCredentialsRejectedException(
      toPublicErrorMessage(providerError, "Failed to list accounts."),
    )
    // The stored error code is a fixed enum; the specific reason rides on the
    // exception so the callback can put it in the redirect.
    const cause = connectFailureCauseOf(providerError)
    if (cause) {
      rejection.data = { cause }
    }
    throw rejection
  }

  const hasNoCandidates = candidates.length === 0
  if (shouldRecord) {
    await userService.recordConnectionAuthorization({
      ...sessionAuthorizationRecord(session, auth, verifiedActor),
      phase: hasNoCandidates
        ? "candidateListingFailed"
        : "candidateListingSucceeded",
      candidateCount: candidates.length,
      unavailableCandidateCount: candidates.filter(
        (candidate) => candidate.unavailableReason,
      ).length,
      connectSessionErrorCode: hasNoCandidates ? "no_candidates" : null,
    })
  }

  return await attachCandidates(session, candidates)
}

/**
 * Turns already-listed candidates into the session's `awaiting_selection`
 * targets and stores the selectable ones encrypted. The single attach path:
 * `listAndAttachCandidates` reaches it after calling the provider, and a
 * caller that built the candidates itself (a pasted System User token) calls
 * it directly.
 */
export const attachCandidates = async (
  session: ConnectSessionModel,
  candidates: ConnectionCandidate[],
): Promise<ConnectSessionModel> => {
  if (candidates.length === 0) {
    await failSession(session, "no_candidates")
    throw connectionNoCandidatesException()
  }

  const sourceIds = candidates
    .filter((candidate) => !candidate.alreadyConnected)
    .map((candidate) => candidate.sourceId)
  const existingConnections =
    await connectionRepository.findByProviderAndSourceIdsAnyWorkspace({
      provider: session.provider,
      sourceIds,
    })
  const existingBySourceId = new Map<string, ConnectionModel>()
  for (const existing of existingConnections) {
    if (!existingBySourceId.has(existing.sourceId)) {
      existingBySourceId.set(existing.sourceId, existing)
    }
  }
  const heldByOtherWorkspaceSourceIds = KEEP_ROW_GLOBALLY_UNIQUE_PROVIDERS.has(
    session.provider,
  )
    ? findSourceIdsHeldByOtherWorkspace(
        existingConnections,
        session.workspaceId,
      )
    : new Set<string>()

  // `instagram` (native login) and `instagramFacebook` (linked via Facebook)
  // share one physical `IntegrationInstagram.igId` identity column but are
  // stored under distinct `Connection.provider` values, so the
  // provider-scoped lookup above can never see a sourceId already connected
  // under the sibling provider — even once every legacy row has been
  // backfilled into `Connection`. Cross-check the shared satellite column
  // directly so the picker still greys out an account connected via the
  // other login path. A satellite row surviving a `needs_reauth`/`paused`
  // connection must NOT grey out the candidate — only an ACTIVE sibling
  // connection does (`findActiveWorkspacesByIgIds` joins through to the
  // real `Connection` status so a needs_reauth/paused row stays selectable
  // for reconnect).
  const crossProviderWorkspaceByIgId = new Map<string, string>()
  if (
    (session.provider === "instagram" ||
      session.provider === "instagramFacebook") &&
    sourceIds.length > 0
  ) {
    const rows =
      await integrationInstagramRepository.findActiveWorkspacesByIgIds({
        igIds: sourceIds,
      })
    for (const row of rows) {
      crossProviderWorkspaceByIgId.set(row.igId, row.workspaceId)
    }
  }
  const targets = candidates.map((candidate) => {
    const base = {
      id: candidate.sourceId,
      name: candidate.displayName,
      avatarUrl: candidate.avatarUrl,
    }
    if (candidate.alreadyConnected) {
      return {
        ...base,
        selectable: false,
        alreadyConnected: candidate.alreadyConnected,
      }
    }
    const existing = existingBySourceId.get(candidate.sourceId)
    const crossProviderWorkspaceId = crossProviderWorkspaceByIgId.get(
      candidate.sourceId,
    )
    const heldByOtherWorkspaceSatellite = heldByOtherWorkspaceSourceIds.has(
      candidate.sourceId,
    )
    const activeExisting = activeConnectionScope(existing, session.workspaceId)
      ? existing
      : undefined
    if (
      activeExisting ||
      heldByOtherWorkspaceSatellite ||
      crossProviderWorkspaceId
    ) {
      // The first row is this workspace's own disconnected one when another
      // workspace holds the account: report where the account is held.
      const connectedWorkspaceId =
        activeExisting?.workspaceId ??
        (heldByOtherWorkspaceSatellite ? undefined : crossProviderWorkspaceId)
      const scope: "this_workspace" | "other_workspace" =
        connectedWorkspaceId === session.workspaceId
          ? "this_workspace"
          : "other_workspace"
      return {
        ...base,
        selectable: false,
        alreadyConnected: scope,
      }
    }
    if (candidate.unavailableReason) {
      return {
        ...base,
        selectable: false,
        disabledReason: candidate.unavailableReason,
      }
    }
    return {
      ...base,
      selectable: true,
    }
  })

  // Encrypts only the selectable candidates — not the exchanged `auth` — so
  // each one's own distinct `auth` (a multi-account provider's per-page
  // token, e.g. Messenger) survives to `connectTargets`. Already-connected
  // and unavailable candidates are never stored: their targets are not
  // selectable, and `connectTargets` rejects them from the target alone.
  // For a single-target/`describe()`-fallback provider this is a
  // one-element array holding the same `auth` `exchangeCode` returned. AAD
  // binds the ciphertext to this exact session so it cannot be replayed
  // against another session's row.
  const selectableSourceIds = new Set(
    targets.filter((target) => target.selectable).map((target) => target.id),
  )
  const encryptedAuth = await encryptUtils.encryptObject(
    candidates.filter((candidate) =>
      selectableSourceIds.has(candidate.sourceId),
    ),
    `connect-session:${session.id}`,
  )
  return await connectSessionService.attachAuthorization({
    id: session.id,
    workspaceId: session.workspaceId,
    encryptedAuth,
    targets,
  })
}

/**
 * How a failed reconnect commit ends its session. A link revoked or rebound
 * while the browser round trip ran is an expected end for a link, and a pasted
 * token the login may not replace is a refusal; neither is an internal failure.
 */
const reconnectFailureCode = (
  session: ConnectSessionModel,
  err: unknown,
): ConnectSessionErrorCode => {
  if (!(err instanceof ChatbotXException)) {
    return "internal_error"
  }
  if (err.code === "connectLinkUnavailable") {
    return "expired"
  }
  return err.code === "connectionManualTokenUpdateRequired"
    ? "provider_denied"
    : unsavedResultCode(session, err)
}

/**
 * A provider with one account per workspace: another workspace may have taken
 * the account over since this connection stopped working, and a reconnect must
 * not end with both on it.
 */
const assertAccountNotInUse = async (
  session: ConnectSessionModel,
  sourceId: string,
): Promise<void> => {
  const connections =
    await connectionRepository.findByProviderAndSourceIdsAnyWorkspace({
      provider: session.provider,
      sourceIds: [sourceId],
    })
  const isInUse = connections.some(
    (connection) =>
      activeConnectionScope(connection, session.workspaceId) ===
      "other_workspace",
  )
  if (isInUse) {
    await failSession(session, "already_connected", ["authorized"])
    const inUse = connectionAlreadyConnectedException()
    inUse.data = { cause: "account_in_use" }
    throw inUse
  }
}

/**
 * `completeAuthorization`'s reconnect path: verifies the freshly
 * re-authorized identity (`provider.describe(auth).sourceId`) matches the
 * target `Connection`'s own `sourceId` — a user can grant access to a
 * DIFFERENT account than the one being reconnected, which must not
 * silently overwrite the wrong connection's auth — then saves the new
 * auth and transitions the connection back to healthy.
 */
const completeReconnect = async (input: {
  session: ConnectSessionModel & { targetConnectionId: string }
  auth: AuthValue
  verifiedActor: boolean
}): Promise<ConnectSessionModel> => {
  const { session, auth, verifiedActor } = input
  const connection = await connectionRepository.findByIdForWorkspace({
    id: session.targetConnectionId,
    workspaceId: session.workspaceId,
  })
  if (!connection) {
    await failSession(session, "internal_error")
    throw notFoundException("Connection not found")
  }

  const adapter = resolveAdapter(connection.provider)
  // A `legacy:`-prefixed `sourceId` marks a row `backfill-connections.ts`
  // could not resolve a real sourceId for at migration time — it never
  // equals any real candidate's `sourceId`, so a multi-account provider's
  // exact-match lookup below would always report "no candidate" even when
  // the user re-granted access to exactly the one account being
  // reconnected. Accept that single candidate unambiguously; two or more
  // candidates for a legacy row genuinely cannot be resolved to the one
  // connection being reconnected, so that case still falls through to the
  // identity-mismatch rejection below. The same bypass applies to the
  // `describe()`-only (non-multi-account) path further down.
  const isLegacySourceId = connection.sourceId.startsWith("legacy:")
  let candidate: ConnectionCandidate | undefined
  try {
    if (adapter.provider.listCandidates) {
      // An unavailable account is listed for display only, so it is never
      // used for a reconnect.
      const candidates = (
        await adapter.provider.listCandidates({ auth })
      ).filter(({ unavailableReason }) => !unavailableReason)
      if (isLegacySourceId) {
        candidate = candidates.length === 1 ? candidates[0] : undefined
      } else {
        candidate = candidates.find(
          ({ sourceId }) => sourceId === connection.sourceId,
        )
      }
    }
  } catch (err) {
    await failSession(session, "internal_error", ["authorized"])
    throw err
  }
  if (adapter.provider.listCandidates && !candidate) {
    await failSession(session, "provider_denied", ["authorized"])
    throw connectionIdentityMismatchException()
  }
  const reconnectAuth = candidate?.auth ?? auth
  let descriptor: ConnectionDescriptor
  try {
    descriptor = adapter.provider.describe(reconnectAuth)
  } catch (err) {
    await failSession(session, "internal_error", ["authorized"])
    throw err
  }
  if (descriptor.sourceId !== connection.sourceId && !isLegacySourceId) {
    await failSession(session, "provider_denied", ["authorized"])
    const mismatch = connectionIdentityMismatchException()
    if (adapter.provider.autoConnectSingle) {
      mismatch.data = { cause: "account_mismatch" }
    }
    throw mismatch
  }
  if (adapter.provider.autoConnectSingle) {
    await assertAccountNotInUse(session, descriptor.sourceId)
  }
  if (isLegacySourceId) {
    const existing = await connectionRepository.findByProviderSourceId({
      workspaceId: connection.workspaceId,
      provider: connection.provider,
      sourceId: descriptor.sourceId,
    })
    if (existing && existing.id !== connection.id) {
      await failSession(session, "provider_denied", ["authorized"])
      throw connectionAlreadyConnectedException()
    }
  }

  await userService.recordConnectionAuthorization({
    // The exchanged user-level auth, not the per-account `reconnectAuth`,
    // so the slot holds the same kind of token a listing capture stores.
    ...sessionAuthorizationRecord(session, auth, verifiedActor),
    phase: "reconnectValidated",
  })

  const foreignKey = resolveForeignKey(connection)
  if (!(adapter.store && foreignKey)) {
    await failSession(session, "internal_error")
    throw connectionNotConfiguredException(connection.provider)
  }
  const store = adapter.store

  const authExpiresAt = authExpiresAtOf(reconnectAuth)
  // `connect.completed`, not `auth.saved`/`recordAuthSaved` — `auth.saved`
  // requires the connection to already be ACTIVE (`connected`/`degraded`)
  // and throws otherwise (`state.ts`), but reconnect's whole purpose is
  // reviving an INACTIVE (`needs_reauth`/`disconnected`) connection.
  // `connect.completed` is the FSM event that actually allows that edge
  // (and consumes quota on it for a channel-kind connection) — the same
  // event `connectFromCredentials`'s revive path uses.
  const ownerId = await resolveOwnerId(connection)
  const quotaConsumption: ConnectionQuotaConsumption = {
    consumed: false,
    workspaceUsageIncremented: false,
  }
  // Read before the transaction opens, for the issuer recheck in it.
  const issuerPolicy = session.connectLinkId
    ? await resolveIssuerPolicy()
    : undefined
  try {
    const { session: updatedSession, connection: updatedConnection } =
      await withQuotaCompensation(
        {
          ownerId,
          quotaConsumption,
          context: {
            connectionId: connection.id,
            sessionId: session.id,
          },
        },
        async () =>
          await db.transaction(async (tx) => {
            // A reconnect link carries the same standing as a connect link: its
            // issuer must still be an admin and its token or grant still exist
            // when the new auth is saved, not only when the session started.
            if (session.connectLinkId && issuerPolicy) {
              await connectLinkService.assertIssuerLive({
                id: session.connectLinkId,
                tx,
                policy: issuerPolicy,
              })
            }
            // Checked here, with the satellite row locked, not only when the
            // reconnect started: the session may have been opened before the
            // Page was converted to a pasted token.
            await guardAuthWrite({
              adapter,
              connection,
              workspaceId: connection.workspaceId,
              incoming: reconnectAuth,
              tx,
            })
            // Connection, then satellite: the lock order of LeadConnector's
            // writers. After the guard, which takes any lock preceding both.
            if (store.locksConnectionFirst) {
              await connectionRepository.findByIdForUpdateById(
                { id: connection.id },
                tx,
              )
            }
            const integrationId = await saveOrInsertSatellite({
              tx,
              workspaceId: connection.workspaceId,
              kind: connection.kind,
              inboxId: connection.inboxId,
              auth: reconnectAuth,
              descriptor,
              extraConfig:
                adapter.provider.candidateToConfig?.(reconnectAuth) ?? {},
              existing: connection,
              store,
            })
            const updatedConnectionRow = await connectionRepository.update(
              {
                id: connection.id,
                workspaceId: connection.workspaceId,
                values: {
                  authExpiresAt,
                  lastError: null,
                  integrationId: integrationId ?? connection.integrationId,
                  ...(isLegacySourceId
                    ? { sourceId: descriptor.sourceId }
                    : {}),
                },
              },
              tx,
            )
            if (!updatedConnectionRow) {
              throw notFoundException("Connection not found")
            }
            const transitioned = await connectionStateService.transition({
              connectionId: connection.id,
              event: "connect.completed",
              ownerId,
              tx,
              quotaConsumption,
            })
            if (session.connectLinkId) {
              await connectLinkService.consumeOrThrow({
                id: session.connectLinkId,
                sessionId: session.id,
                resultConnectionId: connection.id,
                resultInboxId: connection.inboxId ?? null,
                resultExternalAccountId: descriptor.sourceId,
                tx,
              })
            }
            const completedSession =
              await connectSessionService.completeReconnect({
                id: session.id,
                workspaceId: session.workspaceId,
                tx,
                result: {
                  targetId: descriptor.sourceId,
                  status: "connected",
                  connectionId: connection.id,
                },
              })
            return { session: completedSession, connection: transitioned }
          }),
      )
    // Mirrors `connectAndPersist`'s best-effort webhook subscribe, run after
    // the transaction commits — a subscribe failure degrades the already-
    // persisted connection rather than rolling back a successful reconnect.
    await subscribeWebhookBestEffort({
      adapter,
      auth: reconnectAuth,
      connection: updatedConnection,
      ownerId,
    })
    await requestAdSyncDiscoveryAfterConnect(updatedConnection)
    return updatedSession
  } catch (err) {
    await failSession(session, reconnectFailureCode(session, err), [
      "authorized",
    ])
    throw err
  }
}
