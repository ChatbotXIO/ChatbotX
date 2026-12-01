import { HANDOVER_REASONS } from "@chatbotx.io/business/meta-business-agent/schema"
import { z } from "zod"

export const MAX_TEST_MESSAGE_LENGTH = 1000
// The id goes into a lock key and back to Meta: a bounded, plain charset.
const MAX_CONVERSATION_ID_LENGTH = 256
const CONVERSATION_ID_PATTERN = /^[A-Za-z0-9_.:-]+$/

export const sendTestMessageShape = {
  message: z
    .string()
    .min(1)
    .max(MAX_TEST_MESSAGE_LENGTH)
    .describe(
      `What a customer would write, up to ${MAX_TEST_MESSAGE_LENGTH} characters.`,
    ),
  conversationId: z
    .string()
    .max(MAX_CONVERSATION_ID_LENGTH)
    .regex(CONVERSATION_ID_PATTERN)
    .optional()
    .describe(
      "The `conversationId` of the previous reply, to continue the same test chat. Omit it to start a new one.",
    ),
}

export const testReplyResource = z.object({
  reply: z.string(),
  conversationId: z.string(),
  quickReplies: z.array(z.string()),
  handoverReason: z
    .enum(HANDOVER_REASONS)
    .nullable()
    .describe("Set when the agent would hand the customer to a person."),
  noReplyReason: z
    .string()
    .nullable()
    .describe("Why the agent chose not to answer, when `reply` is empty."),
})

export type TestReplyResource = z.infer<typeof testReplyResource>
