import { createId, zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { stepTypes } from "./step-action"

export const optOutSmsStepSchema = z.object({
  id: zodBigintAsString().describe(
    "Step id (numeric string), unique within the flow.",
  ),
  stepType: z
    .literal(stepTypes.enum.optOutSms)
    .describe('Step type discriminator: "optOutSms".'),
})

export type OptOutSmsStepSchema = z.infer<typeof optOutSmsStepSchema>

export const optOutSmsStepDefaultFn = (): OptOutSmsStepSchema => ({
  id: createId(),
  stepType: stepTypes.enum.optOutSms,
})
