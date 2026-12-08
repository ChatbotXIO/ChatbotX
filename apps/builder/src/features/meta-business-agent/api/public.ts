import { z } from "zod"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnMetaBusinessAgentRead,
  possibleErrorsOnMetaBusinessAgentRollout,
  possibleErrorsOnMetaBusinessAgentStoreConnection,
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
import { enableShape } from "../schema/audience"
import { storeConnectionResource } from "../schema/store-connection"
import { sendTestMessageShape, testReplyResource } from "../schema/test-message"
import { metaBusinessAgentAudiencePublicRouter } from "./public-audience"
import { BASE, refFrom, tags } from "./public-base"
import { metaBusinessAgentBehaviourPublicRouter } from "./public-behaviour"
import { metaBusinessAgentBudgetPublicRouter } from "./public-budget"
import { metaBusinessAgentConnectorsPublicRouter } from "./public-connectors"
import { metaBusinessAgentKnowledgePublicRouter } from "./public-knowledge"
import { metaBusinessAgentKnowledgeSourcesPublicRouter } from "./public-knowledge-sources"
import { metaBusinessAgentTestStepsPublicRouter } from "./public-test-steps"

// The agent runs on a connected channel number, and what it knows and how it
// behaves is workspace integration data, so every public procedure sits under
// the `integrations` scope. A DELETE stays allowed on a trial-expired
// workspace (AGENTS.md invariant 14). Declared in each router module so the
// auth-surface guard sees the authenticated base it builds on.
const api =
  workspaceTokenAuthAPIForScope("integrations").use(setRetryAfterOnError)

export const metaBusinessAgentPublicRouter = {
  get: api
    .route({
      method: "GET",
      path: BASE,
      summary: "Get Meta AI agent status",
      description:
        "Returns whether Meta's AI agent can run on a channel number and how far its setup is: `status` (`notSupported`, `unavailable`, `termsRequired`, `noAccess`, `notSetUp`, `off`, `live`, `liveForTestNumbers`) and a `checklist` of business info, FAQs, instructions and store connection. Meta saying no (terms, access, not eligible) is a `status`, not an error. The answer is cached for about 30 seconds and refreshed by every change. Find the inbox with `whatsappChannels.list`.",
      tags,
    })
    .input(metaBusinessAgentInboxRequest)
    .output(agentOverviewResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(({ context, input }) => operations.get(refFrom(context, input))),

  setup: api
    .route({
      method: "POST",
      path: `${BASE}/setup`,
      summary: "Set up Meta AI agent",
      description:
        "Creates Meta's AI agent for a number. Safe to repeat: a number that already has an agent keeps it. The agent stays off until `metaBusinessAgent.enable`. Returns the same status as `metaBusinessAgent.get`.",
      tags,
    })
    .input(metaBusinessAgentInboxRequest)
    .output(agentOverviewResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .handler(({ context, input }) => operations.setup(refFrom(context, input))),

  ...metaBusinessAgentKnowledgePublicRouter,
  ...metaBusinessAgentKnowledgeSourcesPublicRouter,
  ...metaBusinessAgentAudiencePublicRouter,
  ...metaBusinessAgentBehaviourPublicRouter,
  ...metaBusinessAgentConnectorsPublicRouter,
  ...metaBusinessAgentBudgetPublicRouter,
  ...metaBusinessAgentTestStepsPublicRouter,

  getStoreConnection: api
    .route({
      method: "GET",
      path: `${BASE}/store-connection`,
      summary: "Get Meta AI agent store connection",
      description:
        "Returns whether the agent can look up this workspace's products, opening hours and delivery options: `status` (`notConnected`, `connecting`, `connected`, `failed`, `disconnecting`) and, after a failure, an `errorCode`. Reads this workspace only, without calling Meta.",
      tags,
    })
    .input(metaBusinessAgentInboxRequest)
    .output(storeConnectionResource)
    .errors(possibleErrorsOnMetaBusinessAgentRead)
    .handler(({ context, input }) =>
      operations.getStoreConnection(refFrom(context, input)),
    ),

  connectStore: api
    .route({
      method: "PUT",
      path: `${BASE}/store-connection`,
      summary: "Connect store to Meta AI agent",
      description:
        "Lets the agent look up this workspace's products, stock, opening hours and delivery options (never orders or contacts). Sends an access token to Meta and registers three read-only tools there. The store needs at least one visible product. Safe to repeat: it checks and repairs an existing connection. Returns the resulting state.",
      tags,
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
    })
    .input(metaBusinessAgentInboxRequest)
    .output(storeConnectionResource)
    .errors(possibleErrorsOnMetaBusinessAgentStoreConnection)
    .handler(({ context, input }) =>
      operations.connectStore(refFrom(context, input)),
    ),

  disconnectStore: api
    .route({
      method: "DELETE",
      path: `${BASE}/store-connection`,
      summary: "Disconnect store from Meta AI agent",
      description:
        "Revokes the access token at once and removes the connection at Meta, so the agent can no longer look up products. If Meta is unreachable the removal is retried in the background. Allowed on a trial-expired workspace. Disconnecting when nothing is connected succeeds.",
      tags,
      successStatus: 204,
    })
    .input(metaBusinessAgentInboxRequest)
    .errors(possibleErrorsOnMetaBusinessAgentStoreConnection)
    .handler(async ({ context, input }) => {
      await operations.disconnectStore(refFrom(context, input))
    }),

  sendTestMessage: api
    .route({
      method: "POST",
      path: `${BASE}/test-messages`,
      summary: "Send test message to Meta AI agent",
      description:
        "Sends one message to the agent as a customer would and returns its answer, without messaging any real customer. Pass the previous reply's `conversationId` to continue the same chat. Limited to 60 per hour per inbox (429 with `Retry-After`); one request per chat at a time; never retried automatically.",
      tags,
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
    })
    .input(z.object({ ...inboxIdShape, ...sendTestMessageShape }))
    .output(testReplyResource)
    .errors(possibleErrorsOnMetaBusinessAgentWrite)
    .handler(({ context, input }) => {
      const { inboxId, ...message } = input
      return operations.sendTestMessage(
        refFrom(context, { inboxId }),
        message,
        context.resHeaders,
      )
    }),

  enable: api
    .route({
      method: "PUT",
      path: `${BASE}/enabled`,
      summary: "Turn on Meta AI agent",
      description:
        "Turns the agent on. Send an `audience` to set who it answers (it is set and read back first); without one the number keeps the audience it has now (see `metaBusinessAgent.getAudience`). Needs the agent set up, Meta's terms accepted, a payment method on the business account for `everyone` and Meta's conversation routing set up; otherwise it answers 409 with the missing step. Returns the new status.",
      tags,
    })
    .input(z.object({ ...inboxIdShape, ...enableShape }))
    .output(agentOverviewResource)
    .errors(possibleErrorsOnMetaBusinessAgentRollout)
    .handler(({ context, input }) =>
      operations.enable(refFrom(context, input), input.audience),
    ),

  disable: api
    .route({
      method: "DELETE",
      path: `${BASE}/enabled`,
      summary: "Turn off Meta AI agent",
      description:
        "Stops the agent answering. Customers it was holding return to the bot when they next message. Allowed on a trial-expired workspace. Returns the new status.",
      tags,
    })
    .input(metaBusinessAgentInboxRequest)
    .output(agentOverviewResource)
    .errors(possibleErrorsOnMetaBusinessAgentRollout)
    .handler(({ context, input }) =>
      operations.disable(refFrom(context, input)),
    ),
}
