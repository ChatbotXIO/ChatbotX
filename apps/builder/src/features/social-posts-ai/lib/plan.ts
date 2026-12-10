import {
  resolveDestinations,
  socialPostPlanService,
} from "@chatbotx.io/business"
import type { z } from "zod"
import type { createPlanFields, replacePlanItemFields } from "../schema"
import { type Caller, runFor, spendingCall } from "./studio"

/**
 * A plan for the next days: a paid model call (refused in an expired
 * workspace), saved inside the guarded call so a repeat returns the first plan.
 */
export async function createPlanFor(
  ctx: Caller & { createdBy: string | null },
  request: z.output<typeof createPlanFields>,
) {
  return await spendingCall(ctx, "createPlan", async () => {
    const destinationIds = await resolveDestinations({
      destinations: request.destinations,
      workspaceId: ctx.workspace.id,
    })
    const result = await socialPostPlanService.create({
      country: ctx.workspace.targetCountry,
      createdBy: ctx.createdBy,
      days: request.days,
      destinationIds,
      language: request.language,
      postsPerWeek: request.postsPerWeek,
      startDate: request.startDate,
      run: await runFor({
        ctx,
        procedure: "createPlan",
        request,
        resolved: destinationIds,
      }),
      workspaceId: ctx.workspace.id,
    })
    return "plan" in result
      ? { needsBusinessDescription: false, plan: result.plan }
      : { needsBusinessDescription: true, plan: null }
  })
}

/**
 * Another idea for one line of a plan: a paid model call that keeps the line's
 * date, time and format. The idea the line holds now is part of what the call
 * is, so a second replace of the same line (a different line state) is a new
 * call, while a retry of one still in flight is the same call.
 */
export async function replacePlanItemFor(
  ctx: Caller,
  request: z.output<typeof replacePlanItemFields>,
) {
  return await spendingCall(ctx, "replacePlanItem", async () => {
    const current = await socialPostPlanService.getItem({
      itemId: request.itemId,
      planId: request.id,
      workspaceId: ctx.workspace.id,
    })
    return await socialPostPlanService.replaceItem({
      country: ctx.workspace.targetCountry,
      itemId: request.itemId,
      planId: request.id,
      run: await runFor({
        ctx,
        procedure: "replacePlanItem",
        request,
        resolved: {
          ideaId: current.idea.id,
          itemId: request.itemId,
          planId: request.id,
        },
      }),
      workspaceId: ctx.workspace.id,
    })
  })
}
