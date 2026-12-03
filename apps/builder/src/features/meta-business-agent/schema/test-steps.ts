import {
  STEP_KINDS,
  STEP_STATUSES,
} from "@chatbotx.io/business/meta-business-agent/constants"
import { z } from "zod"
import { sendTestMessageShape } from "./test-message"

const MAX_CURSOR_LENGTH = 512
const MAX_STEPS_LIMIT = 100
const DEFAULT_STEPS_LIMIT = 25

export const testConversationIdShape = {
  conversationId: sendTestMessageShape.conversationId
    .unwrap()
    .describe(
      "The `conversationId` of a test reply from metaBusinessAgent.sendTestMessage. Any other id is a 404.",
    ),
}

export const listTestStepsShape = {
  cursor: z
    .string()
    .max(MAX_CURSOR_LENGTH)
    .optional()
    .describe(
      "The `nextCursor` of the previous page. Omit it for the first page.",
    ),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_STEPS_LIMIT)
    .optional()
    .describe(
      `How many turns, 1 to ${MAX_STEPS_LIMIT} (default ${DEFAULT_STEPS_LIMIT}).`,
    ),
}

const testStepResource = z.object({
  kind: z
    .enum(STEP_KINDS)
    .describe("`model`: a model call. `tool`: a tool call."),
  status: z.enum(STEP_STATUSES).nullable(),
  latencyMs: z.number().nullable(),
  modelOutputPreview: z.string().nullable(),
  toolName: z.string().nullable(),
  toolInput: z.string().nullable(),
  toolOutput: z.string().nullable(),
  truncated: z.boolean().describe("True when a text field was cut at 64 KB."),
})

export const testStepsResource = z.object({
  turns: z.array(
    z.object({
      turnId: z.string(),
      timestamp: z.coerce
        .date()
        .nullable()
        .describe(
          "When the turn started. Match it to a reply by time: turns carry no message id.",
        ),
      latencyMs: z.number().nullable(),
      steps: z.array(testStepResource),
    }),
  ),
  nextCursor: z
    .string()
    .nullable()
    .describe(
      "Pass it as `cursor` for more. A page can be short or empty while this is still set.",
    ),
})
