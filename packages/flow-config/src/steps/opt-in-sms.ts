import { createId, zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { stepTypes } from "./step-action"

export const optInSmsStepSchema = z.object({
  id: zodBigintAsString().describe(
    "Step id (numeric string), unique within the flow.",
  ),
  stepType: z
    .literal(stepTypes.enum.optInSms)
    .describe('Step type discriminator: "optInSms".'),
})

export type OptInSmsStepSchema = z.infer<typeof optInSmsStepSchema>

export const optInSmsStepDefaultFn = (): OptInSmsStepSchema => ({
  id: createId(),
  stepType: stepTypes.enum.optInSms,
})
