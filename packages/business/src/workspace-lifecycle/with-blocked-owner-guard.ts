import { planStatuses, ROOT_TENANT_ID } from "@chatbotx.io/database/partials"
import { tenantService } from "../enterprise/tenant/service"
import { logger } from "../logger"
import { isBillingEnabled } from "../user/entitlements"
import { userQuotaService } from "../user-quota/service"
import { workspaceService } from "../workspace/service"
import {
  resolveWorkspaceFreezeReason,
  type WorkspaceFreezeReason,
} from "./predicates"

/**
 * Whether a sub-account's workspace is paused by its reseller: the tenant is
 * suspended (no white label), or the reseller's own status blocks access. A
 * `past_due` reseller does not pause it: their customers have already paid them.
 * Their MAC limit is not part of this check.
 */
async function isPausedByReseller(workspace: {
  ownerId: string
  tenantId: string
}): Promise<boolean> {
  if (workspace.tenantId === ROOT_TENANT_ID) {
    return false
  }
  const tenant = await tenantService.findById(workspace.tenantId)
  // The reseller's own workspaces answer to the owner check alone.
  if (!tenant || tenant.ownerId === workspace.ownerId) {
    return false
  }
  if (tenant.status !== "active") {
    return true
  }
  if (!tenant.ownerId) {
    return false
  }
  const { reason, status } = userQuotaService.getAccessStateFromQuota(
    await userQuotaService.getForUser(tenant.ownerId),
  )
  return reason === "status" && status !== planStatuses.enum.past_due
}

/**
 * Why a workspace is frozen (owner entitlement expired, deletion scheduled, or
 * the row already purged) — `freezeReason` is null when it is active.
 * Side-effect free, so request-path callers can gate on it without the
 * job-skip log `withBlockedOwnerGuard` writes.
 */
export async function resolveWorkspaceFreezeReasonById(workspaceId: string) {
  const workspace = await workspaceService.find({ where: { id: workspaceId } })

  // Resolved in two passes on purpose. The Workspace row ALONE decides
  // `missingWorkspace` and `scheduledForDeletion`, so those verdicts never
  // depend on — and can never be broken by — an owner quota read. Only
  // `ownerBlocked` needs entitlements, and only a billing deployment can
  // produce it, so every other install skips the lookup entirely.
  const rowReason = resolveWorkspaceFreezeReason({ workspace })
  let ownerReason: WorkspaceFreezeReason | null = null
  if (!rowReason && workspace && (await isBillingEnabled())) {
    const accessState = await userQuotaService.getAccessState(workspace.ownerId)
    ownerReason = resolveWorkspaceFreezeReason({
      accessState: {
        blocked: accessState.blocked || (await isPausedByReseller(workspace)),
      },
      workspace,
    })
  }
  return {
    freezeReason: rowReason ?? ownerReason,
    ownerId: workspace?.ownerId,
  }
}

/**
 * No-op workspace work for frozen workspaces (owner entitlement expired,
 * deletion scheduled, or the workspace row already purged).
 *
 * Jobs without a workspace identity remain fail-open because they cannot be
 * safely attributed to a tenant here. Once an id IS present the guard is
 * fail-CLOSED: a vanished workspace row means the purge cron already ran, so
 * leftover delayed jobs (smart-delay resumes, wait/follow-up wake-ups) must not
 * execute against a tenant that no longer exists.
 */
export async function withBlockedOwnerGuard<T>(
  workspaceId: string | undefined,
  fn: () => Promise<T>,
): Promise<T | undefined> {
  if (!workspaceId) {
    return await fn()
  }

  const { freezeReason, ownerId } =
    await resolveWorkspaceFreezeReasonById(workspaceId)

  if (freezeReason) {
    logger.info(
      {
        freezeReason,
        ownerId,
        workspaceId,
      },
      "Skipping workspace job for frozen workspace",
    )
    return
  }

  return await fn()
}
