import type { AdsApprovalCategory } from "@chatbotx.io/database/partials"
import { adsSettingsRepository } from "@chatbotx.io/database/repositories/ads-settings"
import { logger } from "../logger"

/**
 * The approval policy's read side and the gate every covered write passes. It
 * sits in the write functions themselves (`updateAdsEntity`,
 * `updateAdsBulkEntities`, `updateAdsEntityStatus`, `deleteAdsEntity`), so the
 * builder, the public API, the CLI and MCP, a bulk call and a retry all meet
 * it: no route decides it. Kept apart from `setApprovalPolicy` (which audits)
 * so the write paths never import the audit context.
 */

/** The categories the workspace requires a second person for; empty (the default) means none. */
export async function getApprovalCategories(
  workspaceId: string,
): Promise<AdsApprovalCategory[]> {
  const row = await adsSettingsRepository.findSettings(workspaceId)
  return row?.approvalRequiredFor ?? []
}

const APPROVED = Symbol("adsApprovedExecution")

/**
 * Proof that a write is the execution of a staged change an approver took. A
 * module-private symbol brands it, so it can never come out of JSON or a
 * validated input: only `approvedExecutionOf` (used by the approval service)
 * makes one. It lifts the gate and the preview token (spent when the change was
 * staged, `previewBound` is what that token decided) and nothing else: the live
 * read, the stale check, the spend guard rails and the claim all still run.
 */
export type ApprovedExecution = {
  readonly [APPROVED]: true
  readonly previewBound: string | null
}

export const approvedExecutionOf = (
  previewBound: string | null,
): ApprovedExecution => ({ [APPROVED]: true, previewBound })

/** What every write function takes besides its input: the caller's replay key, and (approval service only) the proof of an approved execution. */
export type WriteOptions = {
  idempotencyKey?: string | null
  approved?: ApprovedExecution
}

export type ApprovalGateRefusal = "approvalRequired" | "providerUnavailable"

/**
 * Null when the call may go on: it is not a covered kind, the policy does not
 * cover it, or it is an approved execution. A policy that cannot be read
 * refuses (fail closed: a write the policy might forbid is not sent).
 */
export async function approvalGate(input: {
  workspaceId: string
  category: AdsApprovalCategory | null
  approved?: ApprovedExecution
}): Promise<ApprovalGateRefusal | null> {
  if (input.category === null || input.approved !== undefined) {
    return null
  }
  try {
    const categories = await getApprovalCategories(input.workspaceId)
    return categories.includes(input.category) ? "approvalRequired" : null
  } catch (err) {
    logger.error(
      { err, workspaceId: input.workspaceId },
      "Ads approval policy unreadable; the write is refused",
    )
    return "providerUnavailable"
  }
}
