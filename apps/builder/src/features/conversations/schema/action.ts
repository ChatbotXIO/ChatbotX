import { zodBigintAsString } from "@chatbotx.io/utils"
import { botPauseDurationSchema } from "@chatbotx.io/utils/conversation"
import { z } from "zod"
import { bulkUpdateIdsRequest } from "@/features/common/schema"

export const assignConversationSchema = z.object({
  contactIds: z.array(zodBigintAsString()),
  assignedId: z.string().trim().min(1).nullable(),
})
export type AssignConversationSchema = z.infer<typeof assignConversationSchema>

/** Body of the bulk "disable bot" action and private API: the ids plus an optional pause length. */
export const disableBotRequest = bulkUpdateIdsRequest.extend({
  botPauseDuration: botPauseDurationSchema.optional(),
})
export type DisableBotRequest = z.infer<typeof disableBotRequest>
