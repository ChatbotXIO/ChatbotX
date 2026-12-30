import {
  AuthException,
  ConnectionProviderRejectedError,
  oauth2Auth,
  SdkException,
} from "@chatbotx.io/sdk"
import type { ConnectFailureCause } from "@chatbotx.io/utils/connection"
import { z } from "zod"
import { leadConnectorRequest } from "./client"
import {
  LEADCONNECTOR_EXPIRY_MARGIN_MS,
  LEADCONNECTOR_INSTALL_CLOCK_SKEW_MS,
  LEADCONNECTOR_INSTALL_MAX_AGE_MS,
  LEADCONNECTOR_INSTALL_RETRY_DELAY_MS,
  LEADCONNECTOR_MAX_PAGES,
  LEADCONNECTOR_PAGE_SIZE,
  LEADCONNECTOR_SCOPES,
  LEADCONNECTOR_TOKEN_TIMEOUT_MS,
} from "./constants"
import { LeadConnectorApiError } from "./errors"
import { leadConnectorLogger } from "./logger"
import {
  installedLocationsSchema,
  type LeadConnectorAuthValue,
  type LeadConnectorConfig,
  type LeadConnectorGrant,
  type LeadConnectorToken,
  leadConnectorGrantSchema,
  leadConnectorTokenSchema,
  locationSchema,
} from "./schemas"

type SubAccountGrant = {
  token: LeadConnectorToken
  locationId: string
  companyId?: string
}

const rejected = (message: string, cause: ConnectFailureCause) =>
  new ConnectionProviderRejectedError(message, undefined, cause)

const noAccount = () => rejected("No sub-account was approved", "no_account")

/** The app id is the part of the client id before the hyphen. */
export const leadConnectorAppId = (clientId: string): string =>
  clientId.split("-")[0] ?? clientId

const expiresAtOf = (token: LeadConnectorToken): string =>
  new Date(Date.now() + token.expires_in * 1000).toISOString()

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * One retry for a passing failure. The sign-in code is already spent, so giving
 * up on a blip would leave the app installed and the account unselectable.
 */
const retryOnce = async <T>(request: () => Promise<T>): Promise<T> => {
  try {
    return await request()
  } catch (error) {
    if (!(error instanceof LeadConnectorApiError && error.isTransient)) {
      throw error
    }
    await sleep(LEADCONNECTOR_INSTALL_RETRY_DELAY_MS)
    return await request()
  }
}

const requestToken = <T>(
  schema: z.ZodType<T>,
  credential: LeadConnectorConfig,
  grant: Record<string, string>,
): Promise<T> =>
  leadConnectorRequest("oauth/token", schema, {
    method: "post",
    form: {
      client_id: credential.clientId,
      client_secret: credential.clientSecret,
      ...grant,
    },
    timeoutMs: LEADCONNECTOR_TOKEN_TIMEOUT_MS,
  })

/** Accounts whose install is stamped inside this sign-in, across every page. */
const listInstalledSince = async (input: {
  accessToken: string
  companyId: string
  appId: string
  since: number
}): Promise<string[]> => {
  const matches: string[] = []
  let pageToken: string | undefined
  for (let page = 0; page < LEADCONNECTOR_MAX_PAGES; page++) {
    const searchParams = {
      companyId: input.companyId,
      appId: input.appId,
      isInstalled: "true",
      pageSize: String(LEADCONNECTOR_PAGE_SIZE),
      ...(pageToken ? { pageToken } : {}),
    }
    const { items, pagination } = await retryOnce(() =>
      leadConnectorRequest(
        "oauth/installed-locations",
        installedLocationsSchema,
        { accessToken: input.accessToken, searchParams },
      ),
    )
    for (const item of items) {
      if (
        item.isInstalled !== false &&
        Date.parse(item.installedAt ?? "") >= input.since
      ) {
        matches.push(item._id)
      }
    }
    if (!pagination.hasNextPage) {
      return matches
    }
    pageToken = pagination.nextPageToken
    if (!pageToken) {
      break
    }
  }
  // An unread page could hold a second match, so there is nothing safe to pick.
  throw new SdkException(
    "LeadConnector installed accounts could not all be read",
  )
}

/**
 * The earliest install time that can belong to this sign-in. The browser comes
 * back right after the install, so only the last minute counts: the session can
 * be ten minutes old, and another sign-in of the same agency may have installed
 * the app on its own account meanwhile.
 */
const earliestInstallTime = (startedAt: Date, exchangeStartedAt: number) =>
  Math.max(
    startedAt.getTime() - LEADCONNECTOR_INSTALL_CLOCK_SKEW_MS,
    exchangeStartedAt - LEADCONNECTOR_INSTALL_MAX_AGE_MS,
  )

/**
 * The one sub-account approved in this sign-in. HighLevel does not say which it
 * was, so it is found by install time and never guessed.
 */
const selectLocationId = async (input: {
  accessToken: string
  companyId: string
  appId: string
  since: number
}): Promise<string> => {
  let matches = await listInstalledSince(input)
  if (matches.length === 0) {
    await sleep(LEADCONNECTOR_INSTALL_RETRY_DELAY_MS)
    matches = await listInstalledSince(input)
  }
  const [locationId, ...others] = matches
  if (!locationId) {
    throw noAccount()
  }
  if (others.length > 0) {
    throw rejected(
      "Choose one sub-account and connect again",
      "multiple_accounts",
    )
  }
  return locationId
}

/** Turns the sign-in grant into a sub-account token; an agency token goes no further. */
const toSubAccountGrant = async (
  grant: LeadConnectorGrant,
  credential: LeadConnectorConfig,
  installedSince: number | undefined,
): Promise<SubAccountGrant> => {
  const { companyId } = grant
  if (grant.userType === "Location") {
    if (!grant.locationId) {
      throw noAccount()
    }
    return { token: grant, locationId: grant.locationId, companyId }
  }
  if (!companyId || installedSince === undefined) {
    throw noAccount()
  }
  const locationId = await selectLocationId({
    accessToken: grant.access_token,
    companyId,
    appId: leadConnectorAppId(credential.clientId),
    since: installedSince,
  })
  const token = await retryOnce(() =>
    leadConnectorRequest("oauth/location-token", leadConnectorTokenSchema, {
      method: "post",
      accessToken: grant.access_token,
      form: { companyId, locationId },
    }),
  )
  return { token, locationId, companyId }
}

const deleteInstallation = async (input: {
  clientId: string
  accessToken: string
  locationId: string
}): Promise<void> => {
  await leadConnectorRequest(
    `marketplace/app/${encodeURIComponent(leadConnectorAppId(input.clientId))}/installations`,
    z.unknown(),
    {
      method: "delete",
      accessToken: input.accessToken,
      json: { locationId: input.locationId, reason: "Disconnected by user" },
    },
  )
}

/** Best effort: an account left installed cannot be chosen again. */
const removeRefusedInstall = async (
  grant: LeadConnectorGrant,
  credential: LeadConnectorConfig,
  installedSince: number | undefined,
): Promise<void> => {
  try {
    const account = await toSubAccountGrant(grant, credential, installedSince)
    await deleteInstallation({
      clientId: credential.clientId,
      accessToken: account.token.access_token,
      locationId: account.locationId,
    })
  } catch (err) {
    leadConnectorLogger.warn(
      { err },
      "Could not remove the app after a refused sign-in",
    )
  }
}

/** The sub-account itself; also the cheapest call that proves its token works. */
export const fetchLocation = async (accessToken: string, locationId: string) =>
  await leadConnectorRequest(
    `locations/${encodeURIComponent(locationId)}`,
    locationSchema,
    { accessToken },
  )

const readLocationName = async (
  accessToken: string,
  locationId: string,
): Promise<string | undefined> => {
  try {
    const { location } = await fetchLocation(accessToken, locationId)
    return location.name || undefined
  } catch (err) {
    leadConnectorLogger.warn({ err }, "Could not read the sub-account name")
    return
  }
}

export const exchangeLeadConnectorCode = async (input: {
  code: string
  callbackUrl: string
  credential: LeadConnectorConfig
  startedAt?: Date
}): Promise<LeadConnectorAuthValue> => {
  // Read before any request, so slow responses do not move the window.
  const exchangeStartedAt = Date.now()
  const { code, callbackUrl, credential, startedAt } = input
  const installedSince =
    startedAt && earliestInstallTime(startedAt, exchangeStartedAt)
  const grant = await requestToken(leadConnectorGrantSchema, credential, {
    grant_type: "authorization_code",
    code,
    redirect_uri: callbackUrl,
  })
  const granted = new Set(grant.scope?.split(" "))
  if (!LEADCONNECTOR_SCOPES.every((scope) => granted.has(scope))) {
    await removeRefusedInstall(grant, credential, installedSince)
    throw rejected("Not all permissions were approved", "scope_missing")
  }

  const { token, locationId, companyId } = await toSubAccountGrant(
    grant,
    credential,
    installedSince,
  )
  const locationName = await readLocationName(token.access_token, locationId)
  return oauth2Auth(
    credential,
    callbackUrl,
    {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      expiresAt: expiresAtOf(token),
    },
    {
      scope: token.scope ?? grant.scope ?? "",
      locationId,
      ...(companyId ? { companyId } : {}),
      ...(locationName ? { locationName } : {}),
    },
  )
}

/**
 * The refresh token is single use: the caller must hold the refresh lock and
 * save the returned pair before using it.
 */
export const refreshLeadConnectorAuth = async (
  auth: LeadConnectorAuthValue,
): Promise<LeadConnectorAuthValue> => {
  const { refreshToken } = auth.tokens
  if (!refreshToken) {
    throw new AuthException("LeadConnector refresh token not available")
  }
  try {
    const token = await requestToken(leadConnectorTokenSchema, auth, {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      user_type: "Location",
    })
    return {
      ...auth,
      tokens: {
        ...auth.tokens,
        accessToken: token.access_token,
        refreshToken: token.refresh_token,
        expiresAt: expiresAtOf(token),
      },
      metadata: { ...auth.metadata, scope: token.scope ?? auth.metadata.scope },
    }
  } catch (error) {
    if (error instanceof LeadConnectorApiError && error.kind === "dead_grant") {
      throw new AuthException("LeadConnector refresh token was rejected")
    }
    throw error
  }
}

/** The access token to remove the app with, refreshed when it is about to expire. */
const accessTokenForRemoval = async (
  auth: LeadConnectorAuthValue,
): Promise<string> => {
  const expiresInMs = auth.tokens.expiresAt
    ? Date.parse(auth.tokens.expiresAt) - Date.now()
    : Number.POSITIVE_INFINITY
  if (expiresInMs > LEADCONNECTOR_EXPIRY_MARGIN_MS) {
    return auth.tokens.accessToken
  }
  try {
    // Not saved: the removal invalidates the new pair at once.
    const { tokens } = await refreshLeadConnectorAuth(auth)
    return tokens.accessToken
  } catch (error) {
    if (expiresInMs > 0) {
      return auth.tokens.accessToken
    }
    throw error
  }
}

/** Removes the app from this one sub-account, with its own token only. */
export const uninstallLeadConnectorLocation = async (
  auth: LeadConnectorAuthValue,
): Promise<void> => {
  await deleteInstallation({
    clientId: auth.clientId,
    accessToken: await accessTokenForRemoval(auth),
    locationId: auth.metadata.locationId,
  })
}
