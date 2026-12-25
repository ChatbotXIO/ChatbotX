import { z } from "zod"

/** `debug_token`'s `type` for a Meta System User token. */
export const SYSTEM_USER_TOKEN_TYPE = "SYSTEM_USER"

/** Graph `metadata.type` of a Page node (`GET /me?metadata=1`): what a Page access token acts as. */
export const PAGE_NODE_TYPE = "page"

/** App access token (`APP_ID|APP_SECRET`) for the app these credentials identify. */
export const toAppAccessToken = (credentials: {
  clientId: string
  clientSecret: string
}): string => `${credentials.clientId}|${credentials.clientSecret}`

/**
 * What a failed app-token Graph call (`debug_token` run with an app's own
 * `APP_ID|APP_SECRET`) says to the caller.
 */
export const appInspectionFailures = z.enum([
  /** Meta rejected the app's own credentials: a wrong secret, or an app id that no longer exists. */
  "appCredentialsInvalid",
  /** Meta (or the network) could not answer; nothing is known about the app. Retry. */
  "transient",
  /** Meta answered with a definite, non-transient rejection of this one request. */
  "rejected",
])
export type AppInspectionFailure = z.infer<typeof appInspectionFailures>

/** A pasted Meta access token as `debug_token` (or, without an App Secret, plain Graph reads) reports it. */
export type InspectedAccessToken = {
  isValid: boolean
  appId: string | null
  type: string | null
  userId: string | null
  /** Unix seconds; 0 when the token never expires, `null` when Meta did not say. */
  expiresAt: number | null
  /**
   * Granted permissions. `null` when Meta did not report any, which is not the
   * same as `[]` (reported, none granted): callers must not read it as "none".
   */
  scopes: string[] | null
  /** Why Meta calls the token invalid, when it says. */
  error: { code?: number; message?: string; subcode?: number } | null
}
