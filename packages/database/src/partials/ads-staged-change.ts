import { z } from "zod"

/** What the approval policy can cover: a change that can raise the spend, and a delete. */
export const adsApprovalCategories = ["money", "delete"] as const
export const adsApprovalCategorySchema = z.enum(adsApprovalCategories)
export type AdsApprovalCategory = z.infer<typeof adsApprovalCategorySchema>

/**
 * Where a staged change stands. `approving`: one approver took it and its
 * write is running or being resumed. `applied`: the write ran (its answer is in
 * `result`). `failed`: the write was refused for good (`resultCode`). `rejected`
 * and `expired` never wrote anything.
 */
export const adsStagedChangeStates = [
  "pending",
  "approving",
  "applied",
  "failed",
  "rejected",
  "expired",
] as const
export const adsStagedChangeStateSchema = z.enum(adsStagedChangeStates)
export type AdsStagedChangeState = z.infer<typeof adsStagedChangeStateSchema>

/** A staged change waits this long for its approver. */
export const ADS_STAGED_CHANGE_TTL_DAYS = 7
