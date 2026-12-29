import { toCamelCase } from "remeda"

/** Every OAuth callback lives under this prefix, so a cookie set on it never rides on other requests. */
export const OAUTH_NONCE_COOKIE_PATH = "/integrations"

/**
 * The integration type a callback path is served as: the camel-cased first
 * segment after `/integrations/`. The `/integrations/[...integration]` route
 * names its integration with this, and every OAuth start names its callback
 * route with it (`withOAuthNonce`), so the two can never disagree. Kept apart
 * from the nonce module so the route does not load the session code.
 */
export const oauthCallbackProviderOf = (callbackPath: string): string =>
  toCamelCase(callbackPath.split("/")[2] ?? "")
