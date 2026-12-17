import { createId, zodBigintAsString } from "@chatbotx.io/utils"
import { botPauseDurationSchema } from "@chatbotx.io/utils/conversation"
import { z } from "zod"
import { stepTypes } from "./step-action"

export const disableBotStepSchema = z.object({
  id: zodBigintAsString().describe(
    "Step id (numeric string), unique within the flow.",
  ),
  stepType: z
    .literal(stepTypes.enum.disableBot)
    .describe('Step type discriminator: "disableBot".'),
  botPauseDuration: botPauseDurationSchema
    .optional()
    .describe(
      "How long the bot stays paused for the conversation. Omit for the default of 1 day.",
    ),
})

export type DisableBotStepSchema = z.infer<typeof disableBotStepSchema>

export const disableBotStepDefaultFn = (): DisableBotStepSchema => ({
  id: createId(),
  stepType: stepTypes.enum.disableBot,
})
