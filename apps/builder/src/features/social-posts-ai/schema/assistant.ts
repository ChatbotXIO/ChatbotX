import {
  ASSISTANT_MAX_CHARS,
  ASSISTANT_MAX_MESSAGES,
} from "@chatbotx.io/utils/post-assistant"
import { z } from "zod"
import { checkModelChoice, studioModelFields } from "./common"

export const assistantFields = z.strictObject({
  ...studioModelFields,
  messages: z
    .array(
      z.strictObject({
        role: z.enum(["user", "assistant"]),
        text: z.string().trim().min(1).max(ASSISTANT_MAX_CHARS),
      }),
    )
    .min(1)
    .max(ASSISTANT_MAX_MESSAGES)
    .describe(
      `The visible conversation, oldest first, ending with the seller's message (at most ${ASSISTANT_MAX_MESSAGES} turns and ${ASSISTANT_MAX_CHARS} characters in all; 422 beyond). Nothing is stored: send the turns again on every call.`,
    ),
})

export const assistantRequest = assistantFields.superRefine(checkModelChoice)

export const assistantResource = z.object({
  draftIds: z
    .array(z.string())
    .describe(
      "Drafts the assistant saved in this answer (at most 3): open them with `socialPosts.get`. Never scheduled or published.",
    ),
  proposals: z
    .array(
      z.object({
        kind: z.enum(["schedule", "editText"]),
        scheduledAt: z.string().optional(),
        socialPostId: z.string(),
        text: z.string().optional(),
        updatedAt: z
          .string()
          .describe(
            "The post's `updatedAt` when proposed: pass it as `onlyIfUnchangedSince` to `socialPosts.update`, so a post edited since is not overwritten (409 `socialPostChangedMeanwhile`).",
          ),
      }),
    )
    .describe(
      "Changes the assistant suggests and did NOT make: show them to the seller and, only when they agree, apply with `socialPosts.update` (`scheduledAt` or `text`).",
    ),
  reply: z.string().describe("The assistant's answer, to show as is."),
})
