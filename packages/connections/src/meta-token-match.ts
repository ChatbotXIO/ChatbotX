import { resolveOwnerId } from "@chatbotx.io/business/connection"
import {
  connectionProviderUnavailableException,
  metaAppCredentialsInvalidException,
  metaTokenForAnotherAppException,
  metaTokenInvalidException,
  metaTokenMissingScopesException,
  metaTokenNotSystemUserException,
  notFoundException,
} from "@chatbotx.io/business/errors"
import {
  type MetaAppCredentialType,
  platformCredentialService,
  resolveCredentialOwnerIdForWorkspace,
} from "@chatbotx.io/business/platform-credential"
import type {
  MetaOwnAppCredential,
  SystemUserAppSource,
} from "@chatbotx.io/database/partials"
import {
  type AppInspectionFailure,
  appInspectionFailures,
  type InspectedAccessToken,
  PAGE_NODE_TYPE,
  SYSTEM_USER_TOKEN_TYPE,
  toAppAccessToken,
} from "@chatbotx.io/sdk"
import { logger } from "./logger"

export const UPSTREAM_UNAVAILABLE_STATUS = 502

/**
 * What differs per channel in matching a pasted Meta System User token to the
 * account's Meta app: passed as data so every Meta channel supplies its own
 * and reuses the matching.
 */
export type MetaTokenProvider<TPage extends { id: string } = { id: string }> = {
  /** The platform credential type whose app the account holds besides its own Meta app. */
  credentialType: MetaAppCredentialType
  /** The permissions a token must hold to connect. */
  requiredScopes: readonly string[]
  /** The permission whose absence shows as a refused page list (a token with no pages access). */
  listScope: string
  /** The Pages (or accounts) the token reaches; a refusal means the token has no such list. */
  listPages: (input: {
    accessToken: string
    version: string | undefined
  }) => Promise<TPage[]>
  readTokenApp: (input: {
    accessToken: string
    version: string | undefined
  }) => Promise<{ appId: string; name: string | null }>
  /** The id the token acts as and the Graph node `type` it is (`null` when Meta did not say). */
  readTokenSubject: (input: {
    accessToken: string
    version: string | undefined
  }) => Promise<{ id: string; type: string | null }>
  /** Whether a failed Graph call is an outage (retryable), a rejected app credential, or a refusal of that one request. */
  classifyFailure: (err: unknown) => AppInspectionFailure
  inspectAccessToken: (input: {
    inputToken: string
    appAccessToken: string
    version: string | undefined
  }) => Promise<InspectedAccessToken>
}

/**
 * The two accounts a Meta app can belong to for a workspace, which differ
 * under a reseller (white-label) tenant:
 * - `credentialOwnerId`: whose platform credentials the workspace uses, the
 *   tenant's owner for a reseller workspace (the same owner OAuth connects
 *   use), so the effective app is the reseller's;
 * - `accountOwnerId`: the workspace's own owner, whose own Meta app
 *   (`metaOwnApp`) and quota the Page belongs to.
 * Every System User path (token match, token replace, auth write guard) goes
 * through this one function so they agree on which app a Page may be made with.
 */
export const resolveMetaAppOwners = async (
  workspaceId: string,
): Promise<{ credentialOwnerId: string; accountOwnerId: string }> => {
  const [credentialOwnerId, accountOwnerId] = await Promise.all([
    resolveCredentialOwnerIdForWorkspace(workspaceId),
    resolveOwnerId({ kind: "channel", workspaceId }),
  ])
  if (!accountOwnerId) {
    throw notFoundException("Workspace owner not found")
  }
  return { credentialOwnerId, accountOwnerId }
}

/** The two places an owner's Meta app can come from, and so which credential row a Page is bound to. */
export type SystemUserAppBinding = MetaAppCredentialType | "metaOwnApp"

/** The app a matched token belongs to, as the public API reports it. */
export const describeTokenApp = (
  match: Pick<MatchedTokenApp, "binding" | "credential">,
): { appId: string; source: SystemUserAppSource } => ({
  appId: match.credential.clientId,
  source: match.binding.type === "metaOwnApp" ? "ownApp" : "platform",
})

export type MatchedTokenApp<TPage extends { id: string } = { id: string }> = {
  binding: { type: SystemUserAppBinding; credentialId: string }
  credential: Pick<
    MetaOwnAppCredential,
    "clientId" | "clientSecret" | "verifyToken" | "version"
  >
  token: InspectedAccessToken
  /** The System User the token acts as. */
  systemUserId: string
  /** What the token grants; `null` when Meta did not report it (unknown, not "none"). */
  grantedScopes: string[] | null
  /** Whose platform credentials the workspace uses (the tenant owner under a reseller): the owner a connect session records. */
  credentialOwnerId: string
  /**
   * The Pages the token reaches, when matching already listed them (an own app
   * without an App Secret checks the token by listing its Pages): reuse them
   * instead of listing again. Absent when matching did not list.
   */
  pages?: TPage[]
}

type CandidateApp = Pick<MatchedTokenApp, "binding" | "credential">

type MetaAppOwners = Awaited<ReturnType<typeof resolveMetaAppOwners>>

/**
 * The apps a pasted token may belong to, deduplicated by app id: the account's
 * own Meta app first (exact owner, no platform fallback), then the effective
 * app of the provider's channel (the owner's, a reseller's or the platform's). With one app id
 * in both, the own app wins, so the Page is bound to the credential the owner
 * manages.
 */
const listCandidateApps = async (
  provider: MetaTokenProvider,
  { accountOwnerId, credentialOwnerId }: MetaAppOwners,
): Promise<CandidateApp[]> => {
  const [ownApp, platformApp] = await Promise.all([
    platformCredentialService.findOwnerApp({ ownerId: accountOwnerId }),
    platformCredentialService.resolveForOwner({
      ownerId: credentialOwnerId,
      type: provider.credentialType,
      strict: true,
    }),
  ])
  const apps: CandidateApp[] = []
  if (ownApp) {
    apps.push({
      binding: { type: "metaOwnApp", credentialId: ownApp.id },
      credential: ownApp.config,
    })
  }
  if (
    platformApp &&
    !apps.some((app) => app.credential.clientId === platformApp.config.clientId)
  ) {
    apps.push({
      binding: { type: provider.credentialType, credentialId: platformApp.id },
      credential: platformApp.config,
    })
  }
  return apps
}

type AppInspection =
  | {
      kind: "inspected"
      app: CandidateApp
      token: InspectedAccessToken
      pages?: { id: string }[]
    }
  | { kind: "credentialsInvalid"; app: CandidateApp }
  | { kind: "unavailable" }
  | { kind: "rejected" }

/**
 * What a token with no checkable type is reported as: not a System User token.
 * Matched by `matchTokenApp` to `metaTokenNotSystemUser`.
 */
const NOT_SYSTEM_USER_TOKEN_TYPE = "PAGE"

/**
 * An own Meta app saved without its App Secret cannot call `debug_token`, and
 * Meta refuses a token inspecting itself ("You must provide an app access
 * token, or a user access token that is an owner or developer of the app"), so
 * the token type CANNOT be checked by Meta: a System User token is ASSUMED.
 * The token is matched by the app `/app` says it was issued to and acts as the
 * id `/me` names; its permissions are unknown (the Pages it lists with the
 * MESSAGING task are the proof it can message).
 *
 * The one thing that is checked is the Page token, the likeliest wrong paste:
 * `/me?metadata=1` of a Page token is a `page` node, reported as not a System
 * User token before any Page is listed (Meta refuses `/me/accounts` for it). For
 * any other node a refused Page list means the token lacks the list permission.
 * A personal user token cannot be told apart from a System User one this way
 * and passes.
 */
const inspectWithoutSecret = async (
  provider: MetaTokenProvider,
  app: CandidateApp,
  accessToken: string,
): Promise<{ token: InspectedAccessToken; pages?: { id: string }[] }> => {
  const version = app.credential.version
  const tokenApp = await provider.readTokenApp({ accessToken, version })
  if (tokenApp.appId !== app.credential.clientId) {
    // Another app's token can never match this app: do not read its /me or Pages through this app.
    return {
      token: {
        isValid: true,
        appId: tokenApp.appId,
        type: null,
        userId: null,
        expiresAt: null,
        scopes: null,
        error: null,
      },
    }
  }
  const subject = await provider.readTokenSubject({ accessToken, version })
  const inspected = {
    isValid: true,
    appId: tokenApp.appId,
    userId: subject.id,
    expiresAt: null,
    error: null,
  }
  if (subject.type === PAGE_NODE_TYPE) {
    return {
      token: { ...inspected, type: NOT_SYSTEM_USER_TOKEN_TYPE, scopes: null },
    }
  }
  const pages = await provider
    .listPages({ accessToken, version })
    .catch((err: unknown) => {
      // An outage must stay retryable; a refusal means the token has no Pages list.
      if (
        provider.classifyFailure(err) === appInspectionFailures.enum.transient
      ) {
        throw err
      }
      return null
    })
  return {
    token: {
      ...inspected,
      type: SYSTEM_USER_TOKEN_TYPE,
      // A refused Pages list reports the list permission as the one missing.
      scopes:
        pages === null
          ? provider.requiredScopes.filter(
              (scope) => scope !== provider.listScope,
            )
          : null,
    },
    ...(pages ? { pages } : {}),
  }
}

/** Without a secret there is no app credential to blame: a refused read means the token is invalid, an outage is retryable. */
const inspectWithoutSecretOrInvalid = async (
  provider: MetaTokenProvider,
  app: CandidateApp,
  accessToken: string,
): Promise<AppInspection> => {
  try {
    return {
      kind: "inspected",
      app,
      ...(await inspectWithoutSecret(provider, app, accessToken)),
    }
  } catch (err) {
    logger.warn(
      { err, appId: app.credential.clientId },
      "Meta rejected a System User token read without an App Secret",
    )
    if (
      provider.classifyFailure(err) === appInspectionFailures.enum.transient
    ) {
      return { kind: "unavailable" }
    }
    return {
      kind: "inspected",
      app,
      token: {
        isValid: false,
        appId: null,
        type: null,
        userId: null,
        expiresAt: null,
        scopes: null,
        error: null,
      },
    }
  }
}

const inspectWithApp = async (
  provider: MetaTokenProvider,
  app: CandidateApp,
  accessToken: string,
): Promise<AppInspection> => {
  if (!app.credential.clientSecret) {
    return await inspectWithoutSecretOrInvalid(provider, app, accessToken)
  }
  try {
    const token = await provider.inspectAccessToken({
      inputToken: accessToken,
      appAccessToken: toAppAccessToken(app.credential),
      version: app.credential.version,
    })
    return { kind: "inspected", app, token }
  } catch (err) {
    const failure = provider.classifyFailure(err)
    logger.warn(
      { err, appId: app.credential.clientId, failure },
      "Meta debug_token failed while matching a System User token to an app",
    )
    switch (failure) {
      case appInspectionFailures.enum.appCredentialsInvalid:
        return { kind: "credentialsInvalid", app }
      case appInspectionFailures.enum.transient:
        return { kind: "unavailable" }
      default:
        return { kind: "rejected" }
    }
  }
}

/** The app a token no held app matches belongs to, when Meta tells; a failed lookup only leaves the error without the name. */
const findTokenApp = async (
  provider: MetaTokenProvider,
  accessToken: string,
  version: string | undefined,
): Promise<{ appId: string; appName: string | null } | undefined> => {
  try {
    const app = await provider.readTokenApp({ accessToken, version })
    return { appId: app.appId, appName: app.name }
  } catch (err) {
    logger.warn({ err }, "Meta could not name the app of a System User token")
    return
  }
}

/**
 * The refusal for an account that holds no Meta app yet (no platform Messenger
 * credential and no own app): the token's own app is read so the owner can add
 * it, an outage stays retryable, and a token Meta refuses to read is invalid.
 */
const refuseTokenWithoutCandidateApp = async (
  provider: MetaTokenProvider,
  accessToken: string,
): Promise<never> => {
  let tokenApp: Awaited<ReturnType<MetaTokenProvider["readTokenApp"]>>
  try {
    tokenApp = await provider.readTokenApp({ accessToken, version: undefined })
  } catch (err) {
    logger.warn({ err }, "Meta could not read the app of a System User token")
    if (
      provider.classifyFailure(err) === appInspectionFailures.enum.transient
    ) {
      throw connectionProviderUnavailableException(UPSTREAM_UNAVAILABLE_STATUS)
    }
    throw metaTokenInvalidException()
  }
  throw metaTokenForAnotherAppException({
    appId: tokenApp.appId,
    appName: tokenApp.name,
  })
}

/**
 * Finds which of the account's Meta apps a pasted token was issued to, and
 * checks it is a valid System User token holding the permissions the channel
 * needs. Throws typed errors (`@chatbotx.io/business/errors`): an app whose own credentials Meta rejects
 * (`metaAppCredentialsInvalid`, naming it), another app's token
 * (`metaTokenForAnotherApp`),
 * an invalid or expired one (`metaTokenInvalid`), a personal or Page token
 * (`metaTokenNotSystemUser`), missing permissions (`metaTokenMissingScopes`),
 * and Meta being unavailable (`connectionProviderUnavailable`, 502, retryable)
 * — never reported as a mismatch when a check could not be completed.
 * Permissions Meta did not report are unknown and do not fail the match.
 */
export const matchTokenApp = async <TPage extends { id: string }>(
  provider: MetaTokenProvider<TPage>,
  input: {
    workspaceId: string
    accessToken: string
  },
): Promise<MatchedTokenApp<TPage>> => {
  const owners = await resolveMetaAppOwners(input.workspaceId)
  const apps = await listCandidateApps(provider, owners)
  if (apps.length === 0) {
    return await refuseTokenWithoutCandidateApp(provider, input.accessToken)
  }
  const inspections = await Promise.all(
    apps.map((app) => inspectWithApp(provider, app, input.accessToken)),
  )

  const matched = inspections.find(
    (inspection): inspection is Extract<AppInspection, { kind: "inspected" }> =>
      inspection.kind === "inspected" &&
      inspection.token.appId === inspection.app.credential.clientId,
  )
  if (!matched) {
    // A wrong secret or a deleted app is a fixable configuration fault, whatever else happened.
    const brokenApp = inspections.find(
      (
        inspection,
      ): inspection is Extract<AppInspection, { kind: "credentialsInvalid" }> =>
        inspection.kind === "credentialsInvalid",
    )
    if (brokenApp) {
      throw metaAppCredentialsInvalidException(
        brokenApp.app.credential.clientId,
      )
    }
    if (inspections.some(({ kind }) => kind === "unavailable")) {
      throw connectionProviderUnavailableException(UPSTREAM_UNAVAILABLE_STATUS)
    }
    // Meta names no app for a token it calls invalid, so none can be matched.
    const invalid = inspections.find(
      (
        inspection,
      ): inspection is Extract<AppInspection, { kind: "inspected" }> =>
        inspection.kind === "inspected" &&
        !inspection.token.isValid &&
        inspection.token.appId === null,
    )
    if (invalid) {
      throw metaTokenInvalidException(invalid.token.error ?? undefined)
    }
    throw metaTokenForAnotherAppException(
      await findTokenApp(
        provider,
        input.accessToken,
        apps[0]?.credential.version,
      ),
    )
  }

  const { token, app, pages } = matched
  if (!token.isValid) {
    throw metaTokenInvalidException(token.error ?? undefined)
  }
  if (token.type !== SYSTEM_USER_TOKEN_TYPE || !token.userId) {
    throw metaTokenNotSystemUserException()
  }
  if (token.scopes) {
    const missing = provider.requiredScopes.filter(
      (scope) => !token.scopes?.includes(scope),
    )
    if (missing.length > 0) {
      throw metaTokenMissingScopesException(missing)
    }
  }
  return {
    binding: app.binding,
    credential: app.credential,
    token,
    systemUserId: token.userId,
    grantedScopes: token.scopes,
    credentialOwnerId: owners.credentialOwnerId,
    ...(pages ? { pages: pages as TPage[] } : {}),
  }
}
