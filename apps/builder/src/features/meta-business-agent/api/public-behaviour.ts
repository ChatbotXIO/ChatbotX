import { z } from "zod"
import {
  possibleErrorsOnMetaBusinessAgentRead,
  possibleErrorsOnMetaBusinessAgentWrite,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { metaBusinessAgentOperations as operations } from "../lib/operations"
import { setRetryAfterOnError } from "../lib/set-retry-after"
import { inboxIdShape, metaBusinessAgentInboxRequest } from "../schema/agent"
import {
  behaviourResource,
  hasBehaviourChange,
  updateBehaviourShape,
} from "../schema/behaviour"
import { CHANGE_REQUIRED_MESSAGE } from "../schema/knowledge"
import { BASE, refFrom, tags } from "./public-base"

// See `public.ts` for the scope and trial-expired rules.
const api =
  workspaceTokenAuthAPIForScope("integrations").use(setRetryAfterOnError)

export const metaBusinessAgentBehaviourPublicRouter = {
  getBehaviour: api
    .route({
      method: "GET",
      path: `${BASE}/behaviour`,
      summary: "Get Meta AI agent behaviour",
      description:
        "Returns what the agent does around a handoff and silence: whether it releases the chat after its handoff message, what that message says, the follow-up to a silent customer and the phrases it must never use. A follow-up Meta does not report is `{state: off}`.",
      tags,
    })
    .input(metaBusinessAgentInboxRequest)
    .output(behaviourResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(({ context, input }) =>
      operations.getBehaviour(refFrom(context, input)),
    ),

  updateBehaviour: api
    .route({
      method: "PATCH",
      path: `${BASE}/behaviour`,
      summary: "Update Meta AI agent behaviour",
      description:
        "Changes only the parts you send and keeps the others. Send at least one. Turning the follow-up on needs a `delay`; turning it off loses the previous delay and message because Meta does not return them. This changes how the live agent treats customers.",
      tags,
    })
    .input(
      z
        .object({ ...inboxIdShape, ...updateBehaviourShape })
        .refine(hasBehaviourChange, { message: CHANGE_REQUIRED_MESSAGE }),
    )
    .output(behaviourResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .handler(({ context, input }) => {
      const { inboxId, ...patch } = input
      return operations.updateBehaviour(refFrom(context, { inboxId }), patch)
    }),
}
