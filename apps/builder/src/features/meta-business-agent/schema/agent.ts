import { AGENT_STATUSES } from "@chatbotx.io/business/meta-business-agent/schema"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { storeConnectionStatusSchema } from "./store-connection"

/**
 * "0123" and "123" reach the same row but would make different lock, cache and
 * budget keys, so an id from a request is canonical (no leading zero) and at
 * most 18 digits.
 */
const CANONICAL_ID_REGEX = /^(0|[1-9]\d*)$/

const canonicalBigintId = () =>
  zodBigintIdAsString().regex(CANONICAL_ID_REGEX, {
    message: "Must not have leading zeros",
  })

/** Which number a request is about: the inbox of its channel. */
export const inboxIdShape = {
  inboxId: canonicalBigintId().describe(
    "Inbox id of the channel. Get it from whatsappChannels.list (field inboxId).",
  ),
}

/** The session API names the workspace in the path; the public API takes it from the token. */
export const workspaceIdShape = {
  workspaceId: canonicalBigintId().describe("Workspace id."),
}

export const metaBusinessAgentInboxRequest = z.object(inboxIdShape)
export const metaBusinessAgentPrivateInboxRequest = z.object({
  ...workspaceIdShape,
  ...inboxIdShape,
})

const agentStatusSchema = z
  .enum(AGENT_STATUSES)
  .describe(
    "`notSupported`: this channel has no Meta AI agent. `unavailable`: Meta does not offer it for this number (see `unavailableReason`). `termsRequired`: accept Meta's terms for the business account. `noAccess`: Meta refused the connection, reconnect the channel. `notSetUp`: no agent yet, call `setup`. `off`: agent exists but is not answering customers. `live`: answering everyone. `liveForTestNumbers`: answering test numbers only.",
  )

export const agentOverviewResource = z.object({
  status: agentStatusSchema,
  unavailableReason: z
    .string()
    .nullable()
    .describe(
      "Meta's reason when `status` is `unavailable`, otherwise `null`.",
    ),
  checklist: z
    .object({
      businessInfo: z.object({ filledFields: z.number().int() }),
      faqs: z.object({ count: z.number().int() }),
      instructions: z.object({
        active: z.number().int(),
        inReview: z.number().int(),
        blocked: z.number().int(),
      }),
      storeConnection: z.object({ status: storeConnectionStatusSchema }),
    })
    .nullable()
    .describe(
      "What is filled in so far; `null` until the number has an agent.",
    ),
  checkedAt: z.coerce
    .date()
    .describe(
      "When the status was read from Meta (answers are cached for about 30 seconds).",
    ),
})

export type AgentOverviewResource = z.infer<typeof agentOverviewResource>
