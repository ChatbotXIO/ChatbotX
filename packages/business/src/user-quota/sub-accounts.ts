import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import { tenantService } from "../enterprise/tenant/service"
import { isCloud } from "../keys"
import { quotaEnforcementService } from "../quota-enforcement/service"
import { userQuotaService } from "./service"

export type ReserveSubAccountSlotResult =
  | { ok: true }
  | { ok: false; reason: "noOwner" | "limitReached" }

/**
 * True when a tenant may create users: root, off-cloud (cloud limits are never
 * imposed there), or a reseller whose owner has published a default plan.
 * A store outage propagates (5xx) rather than reading as "no default plan".
 */
export function isTenantSignupPlanReady(tenantId: string): Promise<boolean> {
  if (!isCloud() || tenantId === ROOT_TENANT_ID) {
    return Promise.resolve(true)
  }
  return userQuotaService.hasTenantDefaultPlan(tenantId)
}

/** The tenant owner whose pool pays for sub-accounts; null when none applies. */
async function resolveTenantOwnerId(tenantId: string): Promise<string | null> {
  const tenant = await tenantService.findById(tenantId)
  return tenant?.ownerId ?? null
}

/** Atomically reserve one sub-account slot from the tenant owner's pool. */
export async function reserveSubAccountSlot(
  tenantId: string,
): Promise<ReserveSubAccountSlotResult> {
  if (!isCloud() || tenantId === ROOT_TENANT_ID) {
    return { ok: true }
  }
  const ownerId = await resolveTenantOwnerId(tenantId)
  if (!ownerId) {
    return { ok: false, reason: "noOwner" }
  }
  const result = await quotaEnforcementService.tryConsume({
    userId: ownerId,
    metric: "subAccounts",
  })
  return result.ok ? { ok: true } : { ok: false, reason: "limitReached" }
}

/** Release one sub-account slot back to the tenant owner's pool. */
export async function releaseSubAccountSlot(tenantId: string): Promise<void> {
  if (!isCloud() || tenantId === ROOT_TENANT_ID) {
    return
  }
  const ownerId = await resolveTenantOwnerId(tenantId)
  if (!ownerId) {
    return
  }
  await quotaEnforcementService.release({
    userId: ownerId,
    metric: "subAccounts",
  })
}
