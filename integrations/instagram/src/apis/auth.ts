import {
  DEFAULT_API_VERSION,
  INSTAGRAM_BUSINESS_SCOPES,
  INSTAGRAM_FORCE_REAUTH,
} from "../constants"
import { InstagramException, rescue } from "../exception"
import {
  instagramBusinessClient,
  instagramOAuthClient,
  instagramUnifiedGraphClient,
} from "../lib/http-client"
import { logger } from "../lib/logger"
import { instagramCredentialForLogin } from "./login-type"

export const INSTAGRAM_OAUTH_AUTHORIZE_URL =
  "https://www.instagram.com/oauth/authorize"

// Meta's Graph API renamed the Creator account_type value from "CREATOR" to
// "MEDIA_CREATOR" — accept both so existing and newly connected Creator
// accounts are not rejected as unsupported.
const VALID_ACCOUNT_TYPES = ["BUSINESS", "CREATOR", "MEDIA_CREATOR"] as const

export type InstagramAccount = {
  id: string
  name: string
  username: string
  userId: string
  profile_picture_url?: string
  accessToken: string
}

export type UnifiedInstagramAuthorization = {
  accessToken: string
  clientBusinessId?: string
}

export type InstagramReconnectApp = {
  loginType: "direct" | "unified"
  clientId: string
  clientSecret: string
  /** Set only for `loginType: "unified"`. */
  unifiedLoginConfigId?: string
}

/**
 * The app and login a Reconnect of an `instagram`-credential channel goes
 * through. A channel connected by direct Instagram Login keeps that login and
 * its own app (the client id/secret stored on its auth) after the credential
 * moved to a Unified Login (Meta) app — the Meta app id is not an Instagram
 * App ID, and the old app still signs that channel's webhooks. Without a
 * stored app it uses the Instagram app the credential keeps, if any, and
 * otherwise falls back to Unified Login, matched by `igId`.
 * Both the authorize URL and the callback's code exchange call this with the
 * same row, so they always agree.
 */
export function resolveInstagramReconnectApp(props: {
  credential: {
    clientId: string
    clientSecret: string
    unifiedLoginConfigId?: string
    legacyClientId?: string
    legacyClientSecret?: string
  }
  auth:
    | {
        clientId?: string
        clientSecret?: string
        metadata?: { loginType?: "direct" | "unified" }
      }
    | null
    | undefined
}): InstagramReconnectApp {
  const { credential, auth } = props
  const unified: InstagramReconnectApp = {
    loginType: "unified",
    clientId: credential.clientId,
    clientSecret: credential.clientSecret,
    unifiedLoginConfigId: credential.unifiedLoginConfigId,
  }
  if (!credential.unifiedLoginConfigId) {
    return {
      loginType: "direct",
      clientId: credential.clientId,
      clientSecret: credential.clientSecret,
    }
  }
  if (auth?.metadata?.loginType === "unified") {
    return unified
  }
  if (
    auth?.clientId &&
    auth.clientSecret &&
    auth.clientId !== credential.clientId
  ) {
    return {
      loginType: "direct",
      clientId: auth.clientId,
      clientSecret: auth.clientSecret,
    }
  }
  // A direct channel that stored no app of its own.
  const instagramApp =
    auth && !auth.clientId
      ? instagramCredentialForLogin(credential, "direct")
      : null
  if (instagramApp) {
    return {
      loginType: "direct",
      clientId: instagramApp.clientId,
      clientSecret: instagramApp.clientSecret,
    }
  }
  return unified
}

/**
 * The legacy (non-session) authorize URL, used by the builder's Reconnect
 * button. With `unifiedLoginConfigId` it opens Meta Unified Login, matching
 * what the connection engine's `authorizeUrl` opens for the same credential:
 * once a credential holds a Unified Login configuration its `clientId` is the
 * Meta app id, which `instagram.com/oauth/authorize` rejects.
 */
export function generateAuthUrl({
  clientId,
  redirectUrl,
  stateParams,
  unifiedLoginConfigId,
}: {
  clientId: string
  version?: string
  redirectUrl: string
  stateParams?: Record<string, unknown>
  unifiedLoginConfigId?: string
}): string {
  const state = Buffer.from(JSON.stringify(stateParams ?? {})).toString(
    "base64",
  )
  if (unifiedLoginConfigId) {
    return generateUnifiedAuthUrl({
      clientId,
      configId: unifiedLoginConfigId,
      redirectUrl,
      state,
    })
  }
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUrl,
    response_type: "code",
    state,
    scope: INSTAGRAM_BUSINESS_SCOPES.join(","),
    force_reauth: INSTAGRAM_FORCE_REAUTH,
  })
  return `${INSTAGRAM_OAUTH_AUTHORIZE_URL}?${params.toString()}`
}

export function generateUnifiedAuthUrl({
  clientId,
  configId,
  redirectUrl,
  state,
}: {
  clientId: string
  configId: string
  redirectUrl: string
  state: string
}): string {
  const params = new URLSearchParams({
    client_id: clientId,
    config_id: configId,
    redirect_uri: redirectUrl,
    response_type: "code",
    override_default_response_type: "true",
    state,
  })
  return `https://www.facebook.com/dialog/oauth?${params.toString()}`
}

export function exchangeUnifiedCodeForToken(
  settings: { clientId: string; clientSecret: string; version?: string },
  code: string,
  redirectUrl: string,
): Promise<UnifiedInstagramAuthorization> {
  const version = settings.version ?? DEFAULT_API_VERSION
  const endpoint = `${version}/oauth/access_token`
  return rescue(endpoint, async () => {
    const token = await instagramUnifiedGraphClient.get<{
      access_token: string
    }>(endpoint, {
      searchParams: {
        client_id: settings.clientId,
        client_secret: settings.clientSecret,
        code,
        redirect_uri: redirectUrl,
      },
    })
    const business = await instagramUnifiedGraphClient.get<{
      client_business_id?: string
    }>(`${version}/me`, {
      searchParams: {
        fields: "client_business_id",
        access_token: token.access_token,
      },
    })
    return {
      accessToken: token.access_token,
      clientBusinessId: business.client_business_id,
    }
  })
}

export async function getUnifiedInstagramAccounts(
  accessToken: string,
  version = DEFAULT_API_VERSION,
): Promise<InstagramAccount[]> {
  const endpoint = `${version}/me/assigned_instagram_accounts`
  const accounts: InstagramAccount[] = []
  let after: string | undefined

  do {
    const response = await rescue(endpoint, () =>
      instagramUnifiedGraphClient.get<{
        data: Array<{
          id: string
          username?: string
        }>
        paging?: { cursors?: { after?: string }; next?: string }
      }>(endpoint, {
        searchParams: {
          fields: "id,username",
          access_token: accessToken,
          ...(after ? { after } : {}),
        },
      }),
    )
    accounts.push(
      ...response.data.map((account) => ({
        id: account.id,
        userId: account.id,
        name: account.username ?? account.id,
        username: account.username ?? account.id,
        accessToken,
      })),
    )
    const nextAfter = response.paging?.next
      ? response.paging.cursors?.after
      : undefined
    after = nextAfter && nextAfter !== after ? nextAfter : undefined
  } while (after)

  return accounts
}

export type InstagramCodeExchange = {
  accessToken: string
  /** Permissions the Business Login token exchange reports; null when absent. */
  grantedScopes: string[] | null
  userId: string
}

type RawCodeExchangeEntry = {
  access_token: string
  permissions?: string | string[]
  user_id: string | number
}

const parsePermissions = (
  permissions: string | string[] | undefined,
): string[] | null => {
  if (permissions === undefined) {
    return null
  }
  const list =
    typeof permissions === "string" ? permissions.split(",") : permissions
  const scopes = list.map((scope) => scope.trim()).filter(Boolean)
  return scopes.length > 0 ? scopes : null
}

/**
 * The code exchange answers either with `{ data: [{ access_token, user_id,
 * permissions }] }` (documented) or with the same fields at the top level;
 * `permissions` is a comma-separated string or an array.
 */
export const readCodeExchange = (response: {
  data?: RawCodeExchangeEntry[]
  access_token?: string
  permissions?: string | string[]
  user_id?: string | number
}): InstagramCodeExchange => {
  const entry: Partial<RawCodeExchangeEntry> = response.data?.[0] ?? response
  if (!(entry.access_token && entry.user_id)) {
    throw new Error("Instagram code exchange returned no access token")
  }
  return {
    accessToken: entry.access_token,
    grantedScopes: parsePermissions(entry.permissions),
    userId: String(entry.user_id),
  }
}

// Step 1: exchange authorization code → short-lived user access token + user ID
// (+ the permissions the user granted, when the platform reports them)
export function exchangeCodeForToken(
  settings: { clientId: string; clientSecret: string; version?: string },
  code: string,
  redirectUrl: string,
): Promise<InstagramCodeExchange> {
  const endpoint = "oauth/access_token"

  return rescue(endpoint, async () => {
    const exchanged = readCodeExchange(
      await instagramOAuthClient.post(endpoint, {
        body: new URLSearchParams({
          client_id: settings.clientId,
          client_secret: settings.clientSecret,
          redirect_uri: redirectUrl,
          code,
          grant_type: "authorization_code",
        }),
      }),
    )
    const longLivedToken = await exchangeLongLivedToken(
      {
        clientId: settings.clientId,
        clientSecret: settings.clientSecret,
        version: settings.version,
      },
      exchanged.accessToken,
    )
    return { ...exchanged, accessToken: longLivedToken }
  })
}

export const exchangeLongLivedToken = (
  settings: {
    clientId: string
    clientSecret: string
    version?: string
  },
  accessToken: string,
): Promise<string> => {
  const endpoint = "access_token"

  return rescue(endpoint, async () => {
    const res: { access_token: string; expires_in: number } =
      await instagramBusinessClient.get(endpoint, {
        searchParams: {
          grant_type: "ig_exchange_token",
          client_secret: settings.clientSecret,
          access_token: accessToken,
        },
      })

    return res.access_token
  })
}

export async function fetchInstagramAccount(
  userAccessToken: string,
): Promise<InstagramAccount | null> {
  const endpoint = "me"

  const res = await rescue(endpoint, async () =>
    instagramBusinessClient.get<{
      id: string
      username: string
      user_id: string
      name?: string
      profile_picture_url?: string
      account_type?: string
    }>(endpoint, {
      searchParams: {
        fields: "id,user_id,username,name,profile_picture_url,account_type",
        access_token: userAccessToken,
      },
    }),
  )

  if (
    !VALID_ACCOUNT_TYPES.includes(
      res.account_type as (typeof VALID_ACCOUNT_TYPES)[number],
    )
  ) {
    logger.warn(
      { account_type: res.account_type },
      `Instagram account is not one of the supported account types: ${VALID_ACCOUNT_TYPES.join(", ")}`,
    )
    return null
  }

  return {
    id: res.id,
    name: res.name ?? res.username,
    username: res.username,
    profile_picture_url: res.profile_picture_url,
    userId: res.user_id,
    accessToken: userAccessToken,
  }
}

/**
 * Legacy callers treat an unavailable account as a cancelled or unsupported
 * connect flow. Connection verification uses `fetchInstagramAccount` so it
 * can retain Graph error details for revocation detection.
 */
export const getInstagramAccount = async (
  userAccessToken: string,
): Promise<InstagramAccount | null> => {
  try {
    return await fetchInstagramAccount(userAccessToken)
  } catch (error) {
    if (error instanceof InstagramException) {
      logger.warn(
        { err: error },
        "Failed to fetch Instagram account during connect",
      )
      return null
    }
    throw error
  }
}
