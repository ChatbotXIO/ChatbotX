import { z } from "zod"
import {
  possibleErrorsOnMetaBusinessAgentRead,
  possibleErrorsOnMetaBusinessAgentRollout,
  possibleErrorsOnMetaBusinessAgentTestNumbers,
  possibleErrorsOnMetaBusinessAgentWrite,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { metaBusinessAgentOperations as operations } from "../lib/operations"
import { setRetryAfterOnError } from "../lib/set-retry-after"
import {
  agentOverviewResource,
  inboxIdShape,
  metaBusinessAgentInboxRequest,
} from "../schema/agent"
import {
  addTestNumberResource,
  addTestNumberShape,
  audienceResource,
  hasOneTestNumberIdentity,
  listNoReplyChatsShape,
  noReplyChatsResource,
  setupSummaryResource,
  TEST_NUMBER_IDENTITY_MESSAGE,
  testNumberIdShape,
  updateAudienceShape,
} from "../schema/audience"
import { BASE, refFrom, tags } from "./public-base"

// See `public.ts`: every procedure sits under the `integrations` scope, and a
// DELETE stays allowed on a trial-expired workspace (AGENTS.md invariant 14).
const api =
  workspaceTokenAuthAPIForScope("integrations").use(setRetryAfterOnError)

export const metaBusinessAgentAudiencePublicRouter = {
  getSetupSummary: api
    .route({
      method: "GET",
      path: `${BASE}/setup-summary`,
      summary: "Get Meta AI agent setup summary",
      description:
        "Counts for the optional parts of the setup: audience, test numbers, behaviour, websites, files, connections and the `noReplySeen` watch. A part whose Meta call failed is `{state: unavailable}` and the others still answer, so one outage never hides the rest. Cached for about 30 seconds and refreshed by every change.",
      tags,
    })
    .input(metaBusinessAgentInboxRequest)
    .output(setupSummaryResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(({ context, input }) =>
      operations.getSetupSummary(refFrom(context, input)),
    ),

  getAudience: api
    .route({
      method: "GET",
      path: `${BASE}/audience`,
      summary: "Get Meta AI agent audience",
      description:
        "Returns who the agent answers (`everyone` or `testNumbersOnly`) and the test list, up to `maxTestNumbers` entries. Each entry has an `id` for `metaBusinessAgent.removeTestNumber`.",
      tags,
    })
    .input(metaBusinessAgentInboxRequest)
    .output(audienceResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(({ context, input }) =>
      operations.getAudience(refFrom(context, input)),
    ),

  updateAudience: api
    .route({
      method: "PUT",
      path: `${BASE}/audience`,
      summary: "Update Meta AI agent audience",
      description:
        "Sets who the agent answers. Meta refuses `everyone` (409 `metaBusinessAgentPaymentRequired`) unless the business account has a Meta Business Agent payment method; add one in WhatsApp Manager first. While the agent is on, check the conversation routing before switching to `everyone`. If Meta does not confirm the change (a timeout), the audience is read back and the status Meta now reports is returned. Returns the same status as `metaBusinessAgent.get`.",
      tags,
    })
    .input(z.object({ ...inboxIdShape, ...updateAudienceShape }))
    .output(agentOverviewResource)
    .errors(possibleErrorsOnMetaBusinessAgentRollout)
    .handler(({ context, input }) =>
      operations.updateAudience(refFrom(context, input), input.audience),
    ),

  addTestNumber: api
    .route({
      method: "POST",
      path: `${BASE}/test-numbers`,
      summary: "Add Meta AI agent test number",
      description:
        "Adds a customer to the test list: send a `phoneNumber` with its country code, or a `bsuid`, not both. Safe to repeat: a number already on the list comes back with `alreadyPresent: true` and nothing is added. Meta holds at most 20 entries.",
      tags,
      successStatus: 201,
    })
    .input(
      z
        .object({ ...inboxIdShape, ...addTestNumberShape })
        .refine(hasOneTestNumberIdentity, {
          message: TEST_NUMBER_IDENTITY_MESSAGE,
        }),
    )
    .output(addTestNumberResource)
    .errors(possibleErrorsOnMetaBusinessAgentTestNumbers)
    .handler(({ context, input }) => {
      const { inboxId, ...identity } = input
      return operations.addTestNumber(refFrom(context, { inboxId }), identity)
    }),

  removeTestNumber: api
    .route({
      method: "DELETE",
      path: `${BASE}/test-numbers/{testNumberId}`,
      summary: "Remove Meta AI agent test number",
      description:
        "Takes a customer off the test list. Removing an entry that is already gone succeeds. Allowed on a trial-expired workspace.",
      tags,
      successStatus: 204,
    })
    .input(z.object({ ...inboxIdShape, ...testNumberIdShape }))
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .handler(async ({ context, input }) => {
      await operations.removeTestNumber(
        refFrom(context, input),
        input.testNumberId,
      )
    }),

  listNoReplyChats: api
    .route({
      method: "GET",
      path: `${BASE}/no-reply-chats`,
      summary: "List Meta AI agent chats with no reply seen",
      description:
        "Lists customers outside the test list whose message got no reply while the audience is `testNumbersOnly`: `pending` (waiting, under 5 minutes), `autoTaken` (the bot took the chat over and answered, last 7 days) and `flagged` (the bot was not allowed to take it: a person must reply). A heuristic, not proof: it needs `monitoring: available` in `metaBusinessAgent.getSetupSummary`. Page with `cursor`.",
      tags,
    })
    .input(z.object({ ...inboxIdShape, ...listNoReplyChatsShape }))
    .output(noReplyChatsResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(({ context, input }) => {
      const { inboxId, ...page } = input
      return operations.listNoReplyChats(refFrom(context, { inboxId }), page)
    }),
}
