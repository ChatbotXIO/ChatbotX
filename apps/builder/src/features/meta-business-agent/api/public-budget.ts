import { z } from "zod"
import {
  possibleErrorsOnMetaBusinessAgentBudget,
  possibleErrorsOnMetaBusinessAgentRead,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { metaBusinessAgentOperations as operations } from "../lib/operations"
import { setRetryAfterOnError } from "../lib/set-retry-after"
import { inboxIdShape, metaBusinessAgentInboxRequest } from "../schema/agent"
import {
  budgetResource,
  savedBudgetsResource,
  updateBudgetShape,
} from "../schema/budget"
import { BASE, refFrom, tags } from "./public-base"

// See `public.ts` for the scope and trial-expired rules.
const api =
  workspaceTokenAuthAPIForScope("integrations").use(setRetryAfterOnError)

export const metaBusinessAgentBudgetPublicRouter = {
  getBudget: api
    .route({
      method: "GET",
      path: `${BASE}/budget`,
      summary: "Get Meta AI agent budget",
      description:
        "Returns the usage limits of the business portfolio the number belongs to: they apply to every number of the portfolio. Each has a unit (`tokens` or `aiReplies`), a rolling window and a limit; an empty list means no limit. `version` is for `metaBusinessAgent.updateBudget`. `state: unavailable` means the portfolio could not be found.",
      tags,
    })
    .input(metaBusinessAgentInboxRequest)
    .output(budgetResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(({ context, input }) =>
      operations.getBudget(refFrom(context, input)),
    ),

  updateBudget: api
    .route({
      method: "PUT",
      path: `${BASE}/budget`,
      summary: "Update Meta AI agent budget",
      description:
        "Replaces the whole list of usage limits of the business portfolio. Send the `expectedVersion` from `metaBusinessAgent.getBudget`: if the budgets changed since, it fails with `metaBusinessAgentBudgetChanged` (409). The set is read back after saving and `savedAsSent: false` means it was edited elsewhere meanwhile. Reaching a limit stops new AI replies and hands chats to your team.",
      tags,
    })
    .input(z.object({ ...inboxIdShape, ...updateBudgetShape }))
    .output(savedBudgetsResource)
    .errors(possibleErrorsOnMetaBusinessAgentBudget)
    .handler(({ context, input }) => {
      const { inboxId, ...budget } = input
      return operations.updateBudget(refFrom(context, { inboxId }), budget)
    }),
}
