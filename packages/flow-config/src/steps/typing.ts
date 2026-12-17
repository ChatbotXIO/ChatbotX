import { createId, zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { stepTypes } from "./step-action"

export const TYPING_STEP_MIN_SECONDS = 1
export const TYPING_STEP_MAX_SECONDS = 60

export const typingStepSchema = z.object({
  id: zodBigintAsString().describe(
    "Step id (numeric string), unique within the flow.",
  ),
  stepType: z
    .literal(stepTypes.enum.typing)
    .describe('Step type discriminator: "typing".'),
  seconds: z.coerce
    .number()
    .min(TYPING_STEP_MIN_SECONDS)
    .max(TYPING_STEP_MAX_SECONDS)
    .describe(
      "How long to show typing (where the channel supports it) before the next step runs, in seconds (1-60). On a channel that cannot show typing, the flow only waits.",
    ),
})

export type TypingStepSchema = z.infer<typeof typingStepSchema>

export const typingStepDefaultFn = (
  props?: Partial<TypingStepSchema>,
): TypingStepSchema => ({
  id: createId(),
  seconds: 2,
  ...props,
  stepType: stepTypes.enum.typing,
})
