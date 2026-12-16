import type {
  SocialPostPlanItemModel,
  SocialPostPlanModel,
} from "@chatbotx.io/database/types"
import { ChatbotXException } from "../errors"
import type { PostPlanItem, PostPlanSummary } from "./plan-types"

export const toItem = (row: SocialPostPlanItemModel): PostPlanItem => ({
  date: row.date,
  errorCode: row.errorCode,
  format: row.format,
  id: row.id,
  idea: row.idea,
  socialPostId: row.socialPostId,
  status: row.status,
  time: row.time,
})

export const toSummary = (
  plan: SocialPostPlanModel & { stalled: boolean },
): PostPlanSummary => ({
  createdAt: plan.createdAt.toISOString(),
  days: plan.days,
  destinationIds: plan.destinationIds,
  draftingLeaseExpiresAt: plan.draftingLeaseExpiresAt?.toISOString() ?? null,
  id: plan.id,
  language: plan.language,
  postsPerWeek: plan.postsPerWeek,
  stalled: plan.stalled,
  status: plan.status,
  timezone: plan.timezone,
  updatedAt: plan.updatedAt.toISOString(),
})

export const unprocessable = (code: string, message: string) =>
  new ChatbotXException(message, code, 422)

/** A page with nothing to build ideas from: thrown from `prepare`, before any cost, and turned into a result. */
export class NeedsBusinessDescription extends Error {}
