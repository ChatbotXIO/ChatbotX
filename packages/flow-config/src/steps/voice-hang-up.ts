import { createId, zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { stepTypes } from "./step-action"

export const voiceHangUpStepSchema = z.object({
  id: zodBigintAsString().describe(
    "Step id (numeric string), unique within the flow.",
  ),
  stepType: z
    .literal(stepTypes.enum.voiceHangUp)
    .describe('Step type discriminator: "voiceHangUp".'),
})

export type VoiceHangUpStepSchema = z.infer<typeof voiceHangUpStepSchema>

export const voiceHangUpStepDefaultFn = (): VoiceHangUpStepSchema => ({
  id: createId(),
  stepType: stepTypes.enum.voiceHangUp,
})
