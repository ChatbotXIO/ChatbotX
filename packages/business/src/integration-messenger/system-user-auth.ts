import { messengerLoginTypes } from "@chatbotx.io/database/partials"
import { z } from "zod"

const messengerAuthIdentitySchema = z.looseObject({
  clientId: z.string().optional(),
  tokens: z.looseObject({ accessToken: z.string().optional() }).optional(),
  metadata: z
    .looseObject({
      loginType: messengerLoginTypes.optional(),
      systemUserId: z.string().optional(),
    })
    .optional(),
})

/**
 * The app, login and token of a stored Messenger `auth`, read without the
 * Messenger package (which depends on this one). A row with no `loginType`
 * predates the field and is `facebookLogin`; an auth that does not parse reads
 * as having no app, no token and no System User. A row is a System User row by
 * `loginType` alone, as in SQL (`isSystemUserLoginSql`).
 */
export const readMessengerAuthIdentity = (
  auth: unknown,
): {
  appId: string | undefined
  accessToken: string | undefined
  loginType: z.infer<typeof messengerLoginTypes>
  systemUserId: string | undefined
} => {
  const parsed = messengerAuthIdentitySchema.safeParse(auth)
  const data = parsed.success ? parsed.data : undefined
  return {
    appId: data?.clientId,
    accessToken: data?.tokens?.accessToken,
    loginType:
      data?.metadata?.loginType ?? messengerLoginTypes.enum.facebookLogin,
    systemUserId: data?.metadata?.systemUserId,
  }
}

/** Why a System User token cannot replace the stored auth of a Page. */
const systemUserReplaceBlockers = z.enum(["appChanged", "systemUserChanged"])
export type SystemUserReplaceBlocker = z.infer<typeof systemUserReplaceBlockers>

/**
 * The one rule for putting a System User `incoming` auth over a Page's
 * `stored` auth: the app must be the same, and a Page already connected with a
 * System User keeps that System User. A Facebook Login Page of the same app may
 * be converted. `null` means nothing blocks it.
 */
export const findSystemUserReplaceBlocker = (
  stored: unknown,
  incoming: unknown,
): SystemUserReplaceBlocker | null => {
  const from = readMessengerAuthIdentity(stored)
  const to = readMessengerAuthIdentity(incoming)
  if (from.appId !== to.appId) {
    return systemUserReplaceBlockers.enum.appChanged
  }
  if (
    from.loginType === messengerLoginTypes.enum.systemUser &&
    from.systemUserId !== to.systemUserId
  ) {
    return systemUserReplaceBlockers.enum.systemUserChanged
  }
  return null
}

/** Why a System User token replacement lost to a concurrent change; see `replaceSystemUserAuth`. */
export const systemUserReplaceConflictReasons = z.enum([
  "gone",
  ...systemUserReplaceBlockers.options,
  "credentialChanged",
  "modified",
])
export type SystemUserReplaceConflictReason = z.infer<
  typeof systemUserReplaceConflictReasons
>
