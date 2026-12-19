import { ROOT_TENANT_ID } from "@chatbotx.io/database/partials"
import type { PlatformAiCredentialOwner } from "@chatbotx.io/database/repositories"
import type { AiPlatformScope } from "./types"

/** The key owner a scope names: `null` = ChatbotX. */
export const credentialOwnerOf = (
  scope: AiPlatformScope,
): PlatformAiCredentialOwner =>
  scope.kind === "platform" ? null : scope.userId

/** The tenant whose markup a scope edits. */
export const tenantOfScope = (scope: AiPlatformScope): string =>
  scope.kind === "platform" ? ROOT_TENANT_ID : scope.tenantId
