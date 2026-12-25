import type { SystemUserReplaceConflictReason } from "@chatbotx.io/business/integration-messenger/system-user-auth"
import type {
  SystemUserPageOutcome,
  SystemUserPageUnavailableReason,
} from "@chatbotx.io/database/partials"
import { ORPCError } from "@orpc/client"
import { z } from "zod"
import type { ManualTokenTranslator } from "@/features/channel-connect/lib/manual-token-connect"
import { getClientErrorMessage } from "@/lib/orpc/client-error"

/** The typed refusals a System User token or own Meta app call can answer with, and their message keys. */
const SYSTEM_USER_ERROR_KEYS = {
  connectSessionLimitReached:
    "messenger.systemUser.errors.connectSessionLimitReached",
  connectionManualTokenUpdateRequired:
    "messenger.systemUser.errors.manualTokenUpdateRequired",
  connectionProviderUnavailable:
    "messenger.systemUser.errors.providerUnavailable",
  messengerSystemUserMismatch: "messenger.systemUser.errors.systemUserMismatch",
  metaAppCredentialsInvalid:
    "messenger.systemUser.errors.appCredentialsInvalid",
  metaOwnAppChanged: "messenger.systemUser.errors.ownAppChanged",
  metaOwnAppInUse: "messenger.systemUser.errors.ownAppInUse",
  metaTokenForAnotherApp: "messenger.systemUser.errors.tokenForAnotherApp",
  metaTokenInvalid: "messenger.systemUser.errors.tokenInvalid",
  metaTokenMissingScopes: "messenger.systemUser.errors.tokenMissingScopes",
  metaTokenNotSystemUser: "messenger.systemUser.errors.tokenNotSystemUser",
} as const satisfies Record<string, string>

type SystemUserErrorCode = keyof typeof SYSTEM_USER_ERROR_KEYS

const isSystemUserErrorCode = (code: string): code is SystemUserErrorCode =>
  code in SYSTEM_USER_ERROR_KEYS

const missingScopesData = z.object({ missingScopes: z.string() })
const inUseData = z.object({ connectedPageCount: z.number() })
const anotherAppData = z.object({
  appId: z.string(),
  appName: z.string().optional(),
})

/**
 * The person-facing text of a failed System User token or own Meta app call:
 * the translated message of a typed refusal (with the missing permissions or
 * the page count it carries), otherwise the server's own message, otherwise
 * the generic fallback. Another app's token is worded for the connect flow,
 * where the workspace owner can add that app.
 */
export const systemUserErrorMessage = (
  error: unknown,
  t: ManualTokenTranslator,
): string => {
  if (!(error instanceof ORPCError && isSystemUserErrorCode(error.code))) {
    return getClientErrorMessage(error, t("messages.errorLoadingData"))
  }
  const key = SYSTEM_USER_ERROR_KEYS[error.code]
  if (error.code === "metaTokenMissingScopes") {
    const data = missingScopesData.safeParse(error.data)
    return t(key, {
      scopes: data.success ? data.data.missingScopes.split(",").join(", ") : "",
    })
  }
  if (error.code === "metaTokenForAnotherApp") {
    const data = anotherAppData.safeParse(error.data)
    return data.success
      ? t("messenger.systemUser.errors.tokenForAnotherAppNamed", {
          appId: data.data.appId,
          appName: data.data.appName || data.data.appId,
        })
      : t(key)
  }
  if (error.code === "metaOwnAppInUse") {
    const data = inUseData.safeParse(error.data)
    return t(key, { count: data.success ? data.data.connectedPageCount : 0 })
  }
  return t(key)
}

/**
 * The token update's text: an update must use the Page's own app, so another
 * app's token is never something the owner can add.
 */
export const systemUserUpdateErrorMessage = (
  error: unknown,
  t: ManualTokenTranslator,
): string =>
  error instanceof ORPCError && error.code === "metaTokenForAnotherApp"
    ? t(SYSTEM_USER_ERROR_KEYS.metaTokenForAnotherApp)
    : systemUserErrorMessage(error, t)

/** What a System User token update did to one Page, in words. */
export const SYSTEM_USER_PAGE_OUTCOME_KEYS = {
  conflict: "messenger.systemUser.outcomes.conflict",
  failed: "messenger.systemUser.outcomes.failed",
  missingPageToken: "messenger.systemUser.outcomes.missingPageToken",
  missingTask: "messenger.systemUser.outcomes.missingTask",
  notListed: "messenger.systemUser.outcomes.notListed",
  quotaExceeded: "messenger.systemUser.outcomes.quotaExceeded",
  subscriptionFailed: "messenger.systemUser.outcomes.subscriptionFailed",
  updated: "messenger.systemUser.outcomes.updated",
} as const satisfies Record<SystemUserPageOutcome, string>

/** Why a Page was left unchanged by an update (`outcome: conflict`). */
export const SYSTEM_USER_CONFLICT_KEYS = {
  appChanged: "messenger.systemUser.conflicts.appChanged",
  credentialChanged: "messenger.systemUser.conflicts.credentialChanged",
  gone: "messenger.systemUser.conflicts.gone",
  modified: "messenger.systemUser.conflicts.modified",
  systemUserChanged: "messenger.systemUser.conflicts.systemUserChanged",
} as const satisfies Record<SystemUserReplaceConflictReason, string>

/** Why a Page the token lists cannot be connected with it. */
export const SYSTEM_USER_UNAVAILABLE_KEYS = {
  missingPageToken: "messenger.systemUser.pages.missingPageToken",
  missingTask: "messenger.systemUser.pages.missingTask",
} as const satisfies Record<SystemUserPageUnavailableReason, string>
