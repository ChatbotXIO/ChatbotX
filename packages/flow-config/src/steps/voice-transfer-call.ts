import { createId, zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { flowValidationCodes } from "../validation-codes"
import {
  isValidAuthoredPhoneNumber,
  PHONE_NUMBER_EXPRESSION_MAX,
} from "./call-phone-number"
import { stepTypes } from "./step-action"

/**
 * Transfers the live voice call to another phone number, after everything
 * queued before it has been spoken. The bot leaves the call: nothing after
 * this step is spoken on it.
 */
export const voiceTransferCallStepSchema = z.object({
  id: zodBigintAsString().describe(
    "Step id (numeric string), unique within the flow.",
  ),
  stepType: z
    .literal(stepTypes.enum.voiceTransferCall)
    .describe('Step type discriminator: "voiceTransferCall".'),
  phoneNumber: z
    .string()
    .trim()
    .refine(isValidAuthoredPhoneNumber, flowValidationCodes.invalidPhoneNumber)
    .meta({
      description: `Number the call is transferred to, in international format (E.164, e.g. +14155552671). May embed {{variables}} (max ${PHONE_NUMBER_EXPRESSION_MAX} characters) that resolve to such a number when the step runs.`,
    }),
})

export type VoiceTransferCallStepSchema = z.infer<
  typeof voiceTransferCallStepSchema
>

export const voiceTransferCallStepDefaultFn =
  (): VoiceTransferCallStepSchema => ({
    id: createId(),
    stepType: stepTypes.enum.voiceTransferCall,
    phoneNumber: "",
  })
