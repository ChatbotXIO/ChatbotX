import {
  aiPlatformUnavailableException,
  isPlatformAiProvidersEnabled,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/partials"
import type { UserModel } from "@chatbotx.io/database/types"
import {
  type CredentialScope,
  resolveCredentialScopedUserId,
} from "@/features/platform-credentials/scope"

/**
 * The `userId` an AI provider key action writes for: `undefined` is the
 * platform (ChatbotX) key, a user id is that reseller's own key.
 *
 * `resolveCredentialScopedUserId` answers `undefined` for scope `"user"` on a
 * self-hosted install — fine for channel/payment app credentials, but here
 * that is the platform key, whose traffic carries every workspace's content.
 * It must stay super-admin only, so that case is refused.
 *
 * - `"save"` needs the own-credentials entitlement and a root-tenant user: a
 *   sub-account's workspaces always resolve to its reseller's key, so a key it
 *   saved would never be used.
 * - `"remove"` skips both so a reseller who lost the entitlement, or a
 *   sub-account with an old row, can still delete their own key.
 */
export const resolveAiProviderScopedUserId = async (
  user: UserModel,
  scope: CredentialScope,
  mode: "save" | "remove",
): Promise<string | undefined> => {
  const userId = await resolveCredentialScopedUserId(user, scope, {
    allowWithoutEntitlement: mode === "remove",
  })
  if (scope === "user") {
    if (userId === undefined) {
      throw new ChatbotXException("Unauthorized", "unauthorized", 403)
    }
    if (mode === "save" && user.tenantId !== ROOT_TENANT_ID) {
      throw new ChatbotXException("Unauthorized", "unauthorized", 403)
    }
  }
  if (!isPlatformAiProvidersEnabled()) {
    throw aiPlatformUnavailableException("notConfigured")
  }
  return userId
}
