/**
 * Which login an Instagram connect goes through. Pure: no network, no DB.
 *
 * - `direct`: Instagram Login, the Instagram app (instagram.com/oauth,
 *   graph.instagram.com).
 * - `unified`: Meta Unified Login, the Meta app and its configuration
 *   (facebook.com/dialog/oauth, graph.facebook.com).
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

const UNIFIED_AUTHORIZE_HOSTS = new Set(["www.facebook.com", "facebook.com"])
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
