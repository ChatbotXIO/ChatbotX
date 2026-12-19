import { ROOT_TENANT_ID } from "@chatbotx.io/database/partials"
import type { PlatformAiCredentialOwner } from "@chatbotx.io/database/repositories"
import { tenantService } from "../enterprise/tenant/service"

export type AiPlatformKeyOwner =
  | { ok: true; userId: PlatformAiCredentialOwner }
  | { ok: false; reason: "notConfigured" }

/**
 * Whose AI Platform keys a workspace of `tenantId` uses: the root tenant uses
 * ChatbotX's keys (`userId` NULL); a reseller tenant uses its owner's keys.
 *
 * Never falls back to ChatbotX's keys: a reseller tenant that is missing or
 * has no owner is `notConfigured` (unlike `resolveCredentialOwnerIdForWorkspace`,
 * which falls back to the workspace owner). Keyed by the workspace's stored
 * `tenantId`, never the request host, so the builder and the worker agree.
 * The tenant's status is not consulted, as in the platform credential
 * resolver. Router-safe; the runtime grant resolver (Phase 4) calls it too.
 */
export const resolveAiPlatformKeyOwner = async (
  tenantId: string,
): Promise<AiPlatformKeyOwner> => {
  if (tenantId === ROOT_TENANT_ID) {
    return { ok: true, userId: null }
  }
  const tenant = await tenantService.findById(tenantId)
  if (!tenant?.ownerId) {
    return { ok: false, reason: "notConfigured" }
  }
  return { ok: true, userId: tenant.ownerId }
}
