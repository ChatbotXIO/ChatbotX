import { canUseOwnCredentials, isSuperAdmin } from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import type { UserModel } from "@chatbotx.io/database/types"
import { z } from "zod"
import { isCloud } from "@/env"

export const credentialScopeSchema = z.enum(["user", "platform"])
export type CredentialScope = z.infer<typeof credentialScopeSchema>

/**
 * Resolve the DB `userId` scope for a credential read/write.
 *
 * - `"platform"` → NULL (global default credentials).
 * - `"user"`     → the caller's own credentials in cloud, or the platform-global
 *                  credentials when self-hosted.
 *
 * The platform-global credentials always require a super admin, however the
 * caller asked for them: `scope` comes from the client.
 */
export const resolveCredentialScopedUserId = async (
  user: UserModel,
  scope: CredentialScope,
  options?: { allowWithoutEntitlement?: boolean },
): Promise<string | undefined> => {
  if (scope === "platform" || !isCloud()) {
    if (!(await isSuperAdmin(user))) {
      throw new ChatbotXException("Unauthorized", "unauthorized", 403)
    }
    return
  }
  if (
    !(options?.allowWithoutEntitlement || (await canUseOwnCredentials(user.id)))
  ) {
    throw new ChatbotXException("Unauthorized", "unauthorized", 403)
  }
  return user.id
}
