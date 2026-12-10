import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { attachmentResource } from "@/features/attachments/schema/resource"
import { contactResource } from "@/features/contacts/schema/resource"
import { zodGuestConversationId } from "@/features/integration-webchat/lib/guest-conversation-id"
import { messageTranslationResource } from "@/features/translation/schema/resource"
import { userResource } from "@/features/users/schema/resource"
import { PUBLIC_LIST_MAX_PER_PAGE } from "@/lib/public-api/list"
import { messageResource } from "./resource"

export const listMessagesRequest = z.object({
  workspaceId: zodBigintAsString(),
  perPage: z.coerce
    .number()
    .int()
    .min(1)
    .max(PUBLIC_LIST_MAX_PER_PAGE)
    .optional()
    .default(20),
  cursor: z.string().optional(),
  conversationId: zodBigintAsString().optional(),
  contactInboxId: zodBigintAsString().optional(),
})
export type ListMessagesRequest = z.infer<typeof listMessagesRequest>

export const listMessagesResponse = z.object({
  data: z.array(
    messageResource.and(
      z.object({
        attachments: z.array(attachmentResource),
        user: userResource.optional(),
        contact: contactResource.optional(),
        clientId: z.string().optional(),
        translation: messageTranslationResource.optional(),
      }),
    ),
  ),
  nextCursor: z.string().nullable(),
  prevCursor: z.string().nullable(),
})
export type ListMessagesResponse = z.infer<typeof listMessagesResponse>

export const findMessageRequest = z.object({
  id: zodBigintAsString(),
  workspaceId: zodBigintAsString(),
  createdAt: z.coerce.date(),
})
export type FindMessageRequest = z.infer<typeof findMessageRequest>

export const listGuestMessagesRequest = z.object({
  workspaceId: zodBigintAsString(),
  webchatId: zodBigintAsString(),
  perPage: z.coerce
    .number()
    .int()
    .min(1)
    .max(PUBLIC_LIST_MAX_PER_PAGE)
    .optional()
    .default(20),
  cursor: z.string().optional(),
  guestConversationId: zodGuestConversationId(),
  accessToken: z.string().optional(),
  parentOrigin: z.string().optional(),
})
export type ListGuestMessagesRequest = z.infer<typeof listGuestMessagesRequest>
