import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

export const createTestLinkRequest = z.object({
  id: zodBigintAsString().describe(
    "Messenger comment automation id, from `fbComments.list`.",
  ),
  replyRuleId: z
    .string()
    .nullish()
    .describe(
      "Test this reply rule's private reply (its `id` in `replyRules`) instead of the default one.",
    ),
  inboxId: zodBigintAsString()
    .nullish()
    .describe(
      "Facebook Page (inbox id) to test on. Only needed when the automation answers on every Page and more than one is connected; get ids from `commentAutomations.listAccounts`.",
    ),
})

export const createTestLinkResponse = z.object({
  url: z
    .string()
    .describe(
      "m.me link to open in Messenger. Opening it and tapping Get Started sends the private reply to that Messenger account.",
    ),
  expiresAt: z
    .date()
    .describe("When the link stops working. It also works only once."),
})
export type CreateTestLinkResponse = z.infer<typeof createTestLinkResponse>
