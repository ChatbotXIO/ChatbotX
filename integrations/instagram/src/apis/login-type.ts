/**
 * Which login an Instagram connect goes through. Pure: no network, no DB.
 *
 * - `direct`: Instagram Login, the Instagram app (instagram.com/oauth,
 *   graph.instagram.com).
 * - `unified`: Meta Unified Login, the Meta app and its configuration
 *   (business.facebook.com/<version>/dialog/oauth, graph.facebook.com).
 *
 * A credential with a Unified Login configuration holds the Meta app in
 * `clientId`/`clientSecret`; it still offers `direct` when it keeps the
 * Instagram app in `legacyClientId`/`legacyClientSecret`.
 */
export const instagramLoginTypes = ["direct", "unified"] as const
export type InstagramLoginType = (typeof instagramLoginTypes)[number]

type InstagramLoginCredential = {
  clientId: string
  clientSecret: string
  unifiedLoginConfigId?: string
  legacyClientId?: string
  legacyClientSecret?: string
}

const hasInstagramLoginApp = (credential: InstagramLoginCredential): boolean =>
  Boolean(credential.legacyClientId && credential.legacyClientSecret)

/** The login a connect uses when the caller names none: Unified Login once configured. */
export const defaultInstagramLoginType = (
  credential: InstagramLoginCredential,
): InstagramLoginType =>
  credential.unifiedLoginConfigId ? "unified" : "direct"

/** The logins a credential can connect with, the default first. */
export const availableInstagramLoginTypes = (
  credential: InstagramLoginCredential,
): InstagramLoginType[] => {
  if (!credential.unifiedLoginConfigId) {
    return ["direct"]
  }
  return hasInstagramLoginApp(credential) ? ["unified", "direct"] : ["unified"]
}

/**
 * The credential one login connects with, or `null` when the credential does
 * not offer it. `direct` on a Unified Login credential swaps in the kept
 * Instagram app and drops the configuration, so the authorize URL and the
 * code exchange both use the Instagram app.
 */
export const instagramCredentialForLogin = <
  TCredential extends InstagramLoginCredential,
>(
  credential: TCredential,
  loginType: InstagramLoginType,
): TCredential | null => {
  if (!availableInstagramLoginTypes(credential).includes(loginType)) {
    return null
  }
  const { legacyClientId, legacyClientSecret } = credential
  if (
    loginType === "unified" ||
    !credential.unifiedLoginConfigId ||
    !(legacyClientId && legacyClientSecret)
  ) {
    return credential
  }
  return {
    ...credential,
    clientId: legacyClientId,
    clientSecret: legacyClientSecret,
    unifiedLoginConfigId: undefined,
  }
}

const UNIFIED_AUTHORIZE_HOSTS = new Set([
  "business.facebook.com",
  "www.facebook.com",
  "facebook.com",
])
const DIRECT_AUTHORIZE_HOSTS = new Set(["www.instagram.com", "instagram.com"])

/**
 * The login an authorize URL opens, read back from the URL a connect session
 * stored when it started, so its callback exchanges the code with the same
 * app. `null` for a URL that is neither.
 */
export const instagramLoginTypeFromAuthorizeUrl = (
  authorizeUrl: string,
): InstagramLoginType | null => {
  let host: string
  try {
    host = new URL(authorizeUrl).host
  } catch {
    return null
  }
  if (UNIFIED_AUTHORIZE_HOSTS.has(host)) {
    return "unified"
  }
  if (DIRECT_AUTHORIZE_HOSTS.has(host)) {
    return "direct"
  }
  return null
}

export type InstagramReconnectApp = {
  loginType: InstagramLoginType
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
 * App ID, and the old app still signs that channel's webhooks. A direct
 * channel whose stored app cannot be used goes through the Instagram app the
 * credential keeps, if any; anything else falls back to Unified Login,
 * matched by `igId`.
 * Both the authorize URL and the callback's code exchange call this with the
 * same row, so they always agree.
 */
export function resolveInstagramReconnectApp(props: {
  credential: InstagramLoginCredential
  auth:
    | {
        clientId?: string
        clientSecret?: string
        metadata?: { loginType?: InstagramLoginType }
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
  const instagramApp =
    auth?.metadata?.loginType === "direct"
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
