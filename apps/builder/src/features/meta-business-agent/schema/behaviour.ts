import {
  FOLLOW_UP_DELAYS,
  HANDOFF_MESSAGE_MODES,
} from "@chatbotx.io/business/meta-business-agent/constants"
import { z } from "zod"
import { hasChange, MAX_INFO_LENGTH } from "./knowledge"

const MAX_NEVER_SAY_PHRASES = 100
const MAX_NEVER_SAY_PHRASE_LENGTH = 500

const followUpDelaySchema = z
  .enum(FOLLOW_UP_DELAYS)
  .describe(
    "How long a customer stays silent before the follow-up is sent: 5 or 15 or 30 minutes, 1 or 2 or 8 or 24 hours.",
  )

const handoffMessageSchema = z.object({
  mode: z
    .enum(HANDOFF_MESSAGE_MODES)
    .describe(
      "`default`: Meta's standard message. `aiWritten`: the agent writes one for each chat. `custom`: your own text, which `text` must carry.",
    ),
  text: z
    .string()
    .max(MAX_INFO_LENGTH)
    .nullable()
    .default(null)
    .describe(
      `Your message, up to ${MAX_INFO_LENGTH} characters. Required for \`custom\`, ignored otherwise.`,
    ),
})

const followUpOffSchema = z.object({
  state: z
    .literal("off")
    .describe(
      "No follow-up is sent. Meta does not keep the previous settings.",
    ),
})

const followUpOnInputSchema = z.object({
  state: z.literal("on").describe("Send a follow-up to a silent customer."),
  delay: followUpDelaySchema,
  message: z
    .string()
    .max(MAX_INFO_LENGTH)
    .nullable()
    .optional()
    .describe(
      `What the follow-up says, up to ${MAX_INFO_LENGTH} characters. Omit it to let the agent word it.`,
    ),
})

const followUpInputSchema = z.discriminatedUnion("state", [
  followUpOffSchema,
  followUpOnInputSchema,
])

const followUpOnResourceSchema = z.object({
  state: z.literal("on"),
  delay: followUpDelaySchema
    .nullable()
    .describe(
      "`null` when Meta reports an interval this platform has no label for: read `intervalSeconds`.",
    ),
  intervalSeconds: z.number().int(),
  message: z.string().nullable(),
})

const followUpResourceSchema = z.discriminatedUnion("state", [
  followUpOffSchema,
  followUpOnResourceSchema,
])

export const updateBehaviourShape = {
  releaseAfterHandoff: z
    .boolean()
    .optional()
    .describe(
      "True: the agent releases the chat after its handoff message, so your team or bot takes over. False: it keeps the chat.",
    ),
  handoffMessage: handoffMessageSchema
    .optional()
    .describe("What the agent tells the customer right before a handoff."),
  followUp: followUpInputSchema
    .optional()
    .describe(
      "The nudge sent to a silent customer. Turning it on needs a `delay`. Turning it off loses the previous delay and message: Meta does not return them.",
    ),
  neverSayPhrases: z
    .array(z.string().min(1).max(MAX_NEVER_SAY_PHRASE_LENGTH))
    .max(MAX_NEVER_SAY_PHRASES)
    .optional()
    .describe(
      "Exact phrases the agent must never use: a reply containing one is withheld. This is the full list: it replaces the current one, and `[]` clears it.",
    ),
}

export const hasBehaviourChange = hasChange(
  Object.keys(updateBehaviourShape) as (keyof typeof updateBehaviourShape)[],
)

export const behaviourResource = z.object({
  releaseAfterHandoff: z.boolean(),
  handoffMessage: handoffMessageSchema,
  followUp: followUpResourceSchema,
  neverSayPhrases: z.array(z.string()),
})
