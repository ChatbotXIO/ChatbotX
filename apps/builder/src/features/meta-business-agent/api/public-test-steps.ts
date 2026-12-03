import { z } from "zod"
import { possibleErrorsOnMetaBusinessAgentRead } from "@/lib/orpc/orpc-error-helper"
import { requireFullAccessToken } from "@/middlewares/workspace-token-auth"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { metaBusinessAgentOperations as operations } from "../lib/operations"
import { setRetryAfterOnError } from "../lib/set-retry-after"
import { inboxIdShape } from "../schema/agent"
import {
  listTestStepsShape,
  testConversationIdShape,
  testStepsResource,
} from "../schema/test-steps"
import { BASE, refFrom, tags } from "./public-base"

// See `public.ts` for the scope rules. Steps hold the customer text and tool
// output of a test chat (the diagnostic data policy): a `read_only` token is
// refused even on this GET, and nothing is cached or logged.
const api = workspaceTokenAuthAPIForScope("integrations")
  .use(setRetryAfterOnError)
  .use(requireFullAccessToken)

export const metaBusinessAgentTestStepsPublicRouter = {
  listTestSteps: api
    .route({
      method: "GET",
      path: `${BASE}/test-messages/{conversationId}/steps`,
      summary: "List Meta AI agent test steps",
      description:
        "Shows why the agent answered a test chat the way it did: per turn, the model and tool calls with their latency, tool input and output. Only for a `conversationId` that `metaBusinessAgent.sendTestMessage` issued for this number (any other id is a 404). The text can hold customer data or tokens: it needs a full-access token, is cut at 64 KB per field and is never cached. A page can be short or empty while `nextCursor` is set.",
      tags,
    })
    .input(
      z.object({
        ...inboxIdShape,
        ...testConversationIdShape,
        ...listTestStepsShape,
      }),
    )
    .output(testStepsResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(({ context, input }) => {
      const { inboxId, conversationId, ...page } = input
      return operations.listTestSteps(
        refFrom(context, { inboxId }),
        conversationId,
        page,
      )
    }),
}
