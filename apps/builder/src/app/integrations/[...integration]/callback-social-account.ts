import { socialAccountService } from "@chatbotx.io/business"
import { auditService } from "@chatbotx.io/business/audit"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  type SocialAccountProvider,
  socialAccountProviders,
} from "@chatbotx.io/channel-registry/social-account"
import {
  SOCIAL_CONNECT_SUCCESS,
  type SocialConnectResult,
  socialConnectFailure,
} from "@/features/social-accounts/lib/social-connect-result"
import { SOCIAL_ACCOUNT_OAUTH_FLOW } from "@/features/social-accounts/lib/start-social-account-oauth"
import { assertWorkspaceSuperAdmin } from "@/lib/auth/assert-workspace-super-admin"
import { logger } from "@/lib/log"

type ProviderCredentialConfig = {
  clientId: string
  clientSecret: string
  version?: string
}

/**
 * The callback a publishing connect returns to. Only TikTok keeps a separate
 * publishing login (its own app); Facebook, Instagram and Threads publish with
 * the inbox token and have no publishing connect.
 */
const SOCIAL_ACCOUNT_CALLBACK_PROVIDER: Record<
  string,
  SocialAccountProvider | undefined
> = {
  tiktok: "tiktok",
}

/**
 * Whether a `socialAccount` state belongs to this callback. A state naming a
 * network other than the callback's own (or arriving at a channel with no
 * publishing connect, such as Messenger or Instagram) must never
 * run as a normal channel connect.
 */
export const isOwnSocialAccountCallback = (
  integrationType: string,
  state: { socialProvider?: string },
): boolean =>
  SOCIAL_ACCOUNT_CALLBACK_PROVIDER[integrationType] === state.socialProvider

/** What the callback does with the outcome: a 404 for a forged state, a redirect otherwise. */
export type SocialConnectOutcome = {
  notFound: boolean
  result: SocialConnectResult
}

const NOT_FOUND: SocialConnectOutcome = {
  notFound: true,
  result: socialConnectFailure("notFound"),
}

const outcome = (result: SocialConnectResult): SocialConnectOutcome => ({
  notFound: false,
  result,
})

/** The permission names a `permissionNotGranted` exception carries, as the platform spelled them. */
const missingPermissionsOf = (error: ChatbotXException): string[] =>
  (error.data?.permissions?.toString() ?? "").split(", ").filter(Boolean)

/**
 * Finishes the publishing connect for the OAuth callback.
 *
 * The callback is an API boundary and `state` is attacker-forgeable (base64 JSON
 * round-tripped through the platform), so before any provider call this proves,
 * in order (after `handleCallback` consumed the browser's single-use nonce,
 * issued for exactly this state): the state names this callback's network;
 * the caller is a super admin of the workspace. Only then it exchanges the code
 * and stores the identity, granted permissions and destinations exactly as the platform
 * answered — nothing from `state` beyond the workspace and network is trusted.
 * It creates no inbox, integration or messaging webhook.
 */
export async function completeSocialAccountConnect(input: {
  callbackUrl: string
  code: string
  credentialConfig: ProviderCredentialConfig
  provider: SocialAccountProvider
  request: { ipAddress: string; userAgent: string | undefined }
  state: { flow?: string; socialProvider?: string }
  userId: string
  workspaceId: string
}): Promise<SocialConnectOutcome> {
  const { provider, state, userId, workspaceId } = input

  if (
    state.flow !== SOCIAL_ACCOUNT_OAUTH_FLOW ||
    state.socialProvider !== provider
  ) {
    logger.debug(
      { workspaceId, provider },
      "socialAccount OAuth state is incomplete",
    )
    return NOT_FOUND
  }
  try {
    await assertWorkspaceSuperAdmin(workspaceId)
  } catch {
    logger.info(
      { workspaceId, userId, provider },
      "socialAccount OAuth callback: non-super-admin blocked",
    )
    return NOT_FOUND
  }

  const adapter = socialAccountProviders[provider]
  try {
    const account = await adapter.connect({
      callbackUrl: input.callbackUrl,
      code: input.code,
      settings: input.credentialConfig,
    })
    await socialAccountService.connect({
      account,
      connectedById: userId,
      workspaceId,
    })
  } catch (error) {
    if (
      error instanceof ChatbotXException &&
      error.code === "permissionNotGranted"
    ) {
      return outcome(
        socialConnectFailure(
          "permissionNotGranted",
          missingPermissionsOf(error),
        ),
      )
    }
    logger.error(
      { err: error, workspaceId, provider },
      "social account connect failed",
    )
    return outcome(
      socialConnectFailure(
        adapter.requiresReconnect(error) ? "sessionExpired" : "failed",
      ),
    )
  }

  await auditService.record({
    action: "update",
    detail: `connected a ${provider} account for publishing`,
    ipAddress: input.request.ipAddress,
    userAgent: input.request.userAgent,
    userId,
    workspaceId,
  })
  return outcome(SOCIAL_CONNECT_SUCCESS)
}
