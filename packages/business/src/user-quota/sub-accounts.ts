import { tenantRepository } from "@chatbotx.io/database/repositories/tenant"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import { isCloud } from "../keys"
import { quotaEnforcementService } from "../quota-enforcement/service"
import { userQuotaService } from "./service"

export type ReserveSubAccountSlotResult =
  | { ok: true; ownerId: string | null }
  | { ok: false; reason: "noOwner" | "limitReached" }

/**
 * True when a tenant may create users: root, off-cloud (cloud limits are never
 * imposed there), or a reseller whose owner has published a default plan.
 */
export async function isTenantSignupPlanReady(
  tenantId: string,
): Promise<boolean> {
  if (!isCloud() || tenantId === ROOT_TENANT_ID) {
    return true
  }
  return (await userQuotaService.readDefaultPlanSnapshot(tenantId)) !== null
}

/** Atomically reserve one sub-account slot from the tenant owner's pool. */
export async function reserveSubAccountSlot(
  tenantId: string,
): Promise<ReserveSubAccountSlotResult> {
  if (tenantId === ROOT_TENANT_ID) {
    return { ok: true, ownerId: null }
  }
  const tenant = await tenantRepository.findById(tenantId)
  if (!tenant?.ownerId) {
    return { ok: false, reason: "noOwner" }
  }
  const result = await quotaEnforcementService.tryConsume({
    userId: tenant.ownerId,
    metric: "subAccounts",
  })
  return result.ok
    ? { ok: true, ownerId: tenant.ownerId }
    : { ok: false, reason: "limitReached" }
}

/** Release one sub-account slot back to the tenant owner's pool. */
export async function releaseSubAccountSlot(tenantId: string): Promise<void> {
  if (tenantId === ROOT_TENANT_ID) {
    return
  }
  const tenant = await tenantRepository.findById(tenantId)
  if (!tenant?.ownerId) {
    return
  }
  await quotaEnforcementService.release({
    userId: tenant.ownerId,
    metric: "subAccounts",
  })
}
