import { adsSettingsRepository } from "@chatbotx.io/database/repositories/ads-settings"
import { auditService } from "../audit/service"
import { getApprovalCategories } from "./approval-gate"
import type { ApprovalPolicy, SetApprovalPolicyInput } from "./approval-schema"

/** The workspace's approval policy (empty: off, the default). */
export async function getApprovalPolicy(
  workspaceId: string,
): Promise<ApprovalPolicy> {
  return { requiredFor: await getApprovalCategories(workspaceId) }
}

/**
 * Saves which kinds of change need a second person. A change already staged
 * stays staged when the policy is lowered or switched off; it can still be
 * approved or rejected (or it expires). Who may call it (a superAdmin member,
 * an `adsAdmin` token) is decided by the caller's gate, not here.
 */
export async function setApprovalPolicy(
  workspaceId: string,
  input: SetApprovalPolicyInput,
  actor: { userId?: string } = {},
): Promise<ApprovalPolicy> {
  const requiredFor = [...new Set(input.requiredFor)]
  await adsSettingsRepository.upsertSettings({
    workspaceId,
    change: {
      approvalRequiredFor: requiredFor.length > 0 ? requiredFor : null,
    },
  })
  const saved = await getApprovalPolicy(workspaceId)
  await auditService.record({
    action: "update",
    detail: `ads approval policy: ${JSON.stringify(saved)}`,
    workspaceId,
    ...(actor.userId ? { userId: actor.userId, source: "builder" } : {}),
  })
  return saved
}
