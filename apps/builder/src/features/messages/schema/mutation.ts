import { TRANSLATION_MAX_LENGTH } from "@chatbotx.io/business/translation/channel-limits"
import { channelTypes } from "@chatbotx.io/database/partials"
import { sendProductsContentSchema } from "@chatbotx.io/flow-config"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { zodGuestConversationId } from "@/features/integration-webchat/lib/guest-conversation-id"
import {
  TRANSLATE_NON_TEXT_FIELDS,
  TRANSLATE_PLAIN_TEXT_ONLY_MESSAGE,
} from "@/features/translation/schema/action"
import { translationLanguage } from "@/features/translation/schema/resource"
import { messageAttachmentsField } from "./attachment-upload"

const MAX_FILE_SIZE = 5 * 1000 * 1000

const mediaLibraryFileRequest = z.object({
  path: z
    .string()
    .min(1)
    .describe(
      "Storage path of an existing Media Library file (`path` from `mediaLibrary.listFiles` or `mediaLibrary.createFile`). The file is looked up by this value.",
    ),
  // Display-only; the server resolves the public URL from `path` itself.
  url: z
    .string()
    .optional()
    .describe(
      "Optional public URL, display only; the server resolves the real URL from `path`.",
    ),
  mimeType: z
    .string()
    .min(1)
    .describe("File MIME type, e.g. `image/png`; informational."),
  name: z.string().nullish().describe("File display name; informational."),
  size: z
    .number()
    .int()
    .nonnegative()
    .describe("File size in bytes; informational."),
})

/** Content fields an `attachments` list excludes: a body that also carries one is refused. */
const ATTACHMENTS_EXCLUDED_FIELDS = [
  "files",
  "mediaFile",
  "mediaFileId",
  "mediaFileIds",
  "products",
  "channelPost",
  "flowId",
] as const

const ATTACHMENTS_ALONE_MESSAGE =
  "`attachments` cannot be combined with files, mediaFile, mediaFileId, mediaFileIds, products, channelPost or flowId"

const ATTACHMENTS_TEXT_MESSAGE =
  "`text` must be 1 to 1000 characters when sent with `attachments`"

const messageText = z.string().trim().min(1).max(1000).describe("Message text.")

/**
 * Runs on the raw body, before the union. Every branch strips the keys it does
 * not name, so a body with `attachments` next to other content, or next to text
 * the text branch rejects, would otherwise match a branch that drops that part
 * and send the rest. Kept out of the schema shapes on purpose: the public spec
 * shows `attachments` as one plain array with no "must be absent" fields.
 */
const refuseAttachmentsNextToOtherContent = (
  body: unknown,
  context: z.core.$RefinementCtx,
): unknown => {
  if (typeof body !== "object" || body === null || !("attachments" in body)) {
    return body
  }
  const content: Record<string, unknown> = { ...body }
  if (content.attachments === undefined) {
    return body
  }
  if (ATTACHMENTS_EXCLUDED_FIELDS.some((field) => content[field] != null)) {
    context.addIssue({
      code: "custom",
      path: ["attachments"],
      message: ATTACHMENTS_ALONE_MESSAGE,
    })
  }
  if (
    content.text !== undefined &&
    !messageText.safeParse(content.text).success
  ) {
    context.addIssue({
      code: "custom",
      path: ["text"],
      message: ATTACHMENTS_TEXT_MESSAGE,
    })
  }
  return body
}

const bypassField = z
  .boolean()
  .optional()
  .describe("Skip the WhatsApp standby send gate (agent dismissed the lock).")

const messageBody = z
  .union([
    // Listed first, like the Media Library branches below: z.object() strips
    // unknown keys, so a body that also carries `text` would otherwise match the
    // text branch and silently lose its products. A valid `products` wins; one
    // that fails its own schema falls through to the other branches, as a
    // body with an invalid `flowId` already does.
    z.object({
      products: sendProductsContentSchema.describe(
        "Catalog products to send instead of text, on channels with product messages (WhatsApp today) inside the customer-service window. Product ids come from `products.listSendable` (scope `ecommerce`); put the text in `products.body`. Cannot be combined with text, files, media, `flowId` or a comment reply: when `products` is valid only it is sent. Fails with `validation` (422) when the message breaks the channel's rules, and `productMessageUnresolvable` (422, `data.reason`) when the channel has no product messages, no catalog is connected, or some ids are not sendable.",
      ),
    }),
    // Same ordering reason as `products`: a valid `channelPost` must win over
    // the text branch, which would strip it.
    z.object({
      channelPost: z
        .object({
          channelPostId: zodBigintAsString().describe(
            "Id of the post to send (numeric string), from `channelPostManagement.list` with `shareableOnly=true` on the conversation's inbox.",
          ),
        })
        .describe(
          "One of the business's own posts to send instead of text. Instagram sends the post as a post card; Messenger and Zalo OA (its articles) send a text with the post's name and link. Cannot be combined with text, files, media, `products`, `flowId` or a comment reply: when `channelPost` is valid only it is sent. Refused with `channelPostShareRefused` (422, `data.reason`) when the post was removed, belongs to another inbox, is a kind the channel cannot send, has no link to send, or the channel cannot send posts.",
        ),
    }),
    z.object({
      text: z.string().trim().min(1).max(1000).describe("Message text."),
      files: z
        .array(
          z.instanceof(File).refine((file) => file.size <= MAX_FILE_SIZE, {
            message: "Max image size is 5MB.",
          }),
        )
        .min(1)
        .describe("Media files to attach, up to 5MB each."),
    }),
    z.object({
      text: z.string().trim().min(1).max(1000).describe("Message text."),
      mediaFile: mediaLibraryFileRequest.describe(
        "Media library file reference to attach.",
      ),
    }),
    // Media Library selection identified by DB id — must be listed before
    // the text-only branch below, since z.object() strips unknown keys: if
    // the text-only branch matched first, mediaFileId would be silently
    // dropped and the message would send as plain text.
    z.object({
      text: z.string().trim().min(1).max(1000).describe("Message text."),
      mediaFileId: zodBigintAsString().describe(
        "Media library file id (numeric string) to attach.",
      ),
    }),
    // Multi-select Media Library variant — several images sent as one
    // message. Same union-ordering constraint as mediaFileId above.
    z.object({
      text: z.string().trim().min(1).max(1000).describe("Message text."),
      mediaFileIds: z
        .array(zodBigintAsString())
        .min(1)
        .max(10)
        .describe(
          "Media library file ids (numeric strings) to attach, up to 10.",
        ),
    }),
    z.object({
      text: messageText,
    }),
    z.object({
      files: z
        .array(
          z.instanceof(File).refine((file) => file.size <= MAX_FILE_SIZE, {
            message: "Max image size is 5MB.",
          }),
        )
        .min(1)
        .describe("Media files to attach, up to 5MB each."),
    }),
    z.object({
      mediaFile: mediaLibraryFileRequest.describe(
        "Media library file reference to attach.",
      ),
    }),
    z.object({
      mediaFileId: zodBigintAsString().describe(
        "Media library file id (numeric string) to attach.",
      ),
    }),
    z.object({
      mediaFileIds: z
        .array(zodBigintAsString())
        .min(1)
        .max(10)
        .describe(
          "Media library file ids (numeric strings) to attach, up to 10.",
        ),
    }),
    z.object({
      flowId: zodBigintAsString().describe(
        "Flow id (numeric string) to send instead of a plain message. Get it from `flows.list`.",
      ),
      nodeId: zodBigintAsString()
        .optional()
        .describe(
          "Node id within the flow to start from. Defaults to the flow's start node.",
        ),
    }),
    z.object({
      attachments: messageAttachmentsField,
    }),
  ])
  .and(
    z.object({
      attachments: messageAttachmentsField.optional(),
      inboxId: zodBigintAsString()
        .optional()
        .describe(
          "Optional numeric channel inbox ID. Omit this field to use the existing inbox resolution fallback.",
        ),
      clientId: zodBigintAsString()
        .optional()
        .describe("Client-generated id echoed back for de-duplication."),
      replyToMessageId: z
        .string()
        .optional()
        .describe("Id of the message this one replies to."),
      replyToMessageCreatedAt: z.coerce
        .date()
        .optional()
        .describe("Creation timestamp of the message this one replies to."),
      // When true, the outgoing comment is sent as a comment-anchored private
      // reply DM instead of a public comment reply.
      isPrivateReply: z
        .boolean()
        .optional()
        .describe(
          "When true, sends as a comment-anchored private reply DM instead of a public comment reply.",
        ),
      translate: z
        .boolean()
        .optional()
        .describe(
          "Inbox translation: translate `text` into the customer's language before sending. Only for a plain text message (no files, media, products, flow, reply or private reply). The customer's language must be known (`translation.getConversationState`). Waits at most 10 s for the translation. If translation is off for the conversation or the language is unknown, the text is sent as written and the response says why in `translationFallback`. If the translation fails (no answer in 10 s, a provider error, a rate limit, an unusable answer) nothing is sent and the call fails with `translationNotSent` (`data.reason`); a failure of the AI provider itself also turns translation off for the conversation (`data.conversationTranslation: \"off\"`), so sending again sends the text as written. The stored message is what the customer received; `translation.displayText` is what you wrote.",
        ),
      editedTranslation: z
        .object({
          // A translation can be longer than the sentence it comes from, so it
          // is bounded by the longest channel, not by `text`'s 1000; the
          // conversation's channel limit is checked on send (`tooLong`).
          text: z.string().trim().min(1).max(TRANSLATION_MAX_LENGTH),
          targetLanguage: translationLanguage,
        })
        .optional()
        .describe(
          "A translation you reviewed or edited (from `translation.previewText`), sent as is instead of translating again. Used only when `targetLanguage` still matches the conversation's language; otherwise it is discarded, the text is translated again, and the response sets `editedTranslationDiscarded`. Requires `translate: true`.",
        ),
    }),
  )

export const createMessageRequest = z
  .preprocess<unknown, typeof messageBody, z.input<typeof messageBody>>(
    refuseAttachmentsNextToOtherContent,
    messageBody,
  )
  .superRefine((request, context) => {
    const wantsTranslation =
      request.translate === true || request.editedTranslation !== undefined
    if (!wantsTranslation) {
      return
    }
    if (request.translate !== true) {
      context.addIssue({
        code: "custom",
        path: ["translate"],
        message: "`editedTranslation` requires `translate: true`",
      })
    }
    const asRecord: Record<string, unknown> = request
    const notPlainText = TRANSLATE_NON_TEXT_FIELDS.some(
      (field) => asRecord[field] != null,
    )
    if (notPlainText || typeof asRecord.text !== "string") {
      context.addIssue({
        code: "custom",
        path: ["translate"],
        message: TRANSLATE_PLAIN_TEXT_ONLY_MESSAGE,
      })
    }
  })
export type CreateMessageRequest = z.infer<typeof createMessageRequest>

/**
 * Builder-only variant of `createMessageRequest`: the interactive composer may
 * set `bypassThreadControlLock` to skip the WhatsApp standby send gate after the
 * agent dismisses the routing lock. Kept off `createMessageRequest` itself so the
 * public and private message APIs never accept or advertise it.
 */
export const createMessageWithRoutingBypassRequest = createMessageRequest.and(
  z.object({ bypassThreadControlLock: bypassField }),
)
export type CreateMessageWithRoutingBypassRequest = z.infer<
  typeof createMessageWithRoutingBypassRequest
>

export const createWebchatMessageRequest = z
  .union([
    z.object({
      text: z.string().trim().min(1).max(1000),
      postback: z.string().trim().optional(),
    }),
    z.object({
      flowId: zodBigintAsString(),
    }),
    z.object({
      initRef: z.string(),
    }),
    z.object({
      init: z.literal(true),
    }),
    z.object({
      files: z
        .array(
          z.instanceof(File).refine((file) => file.size <= MAX_FILE_SIZE, {
            message: "Max image size is 5MB.",
          }),
        )
        .min(1),
    }),
  ])
  .and(
    z.object({
      clientId: z.string().optional(),
      workspaceId: zodBigintAsString(),
      webchatId: zodBigintAsString(),
      guestConversationId: zodGuestConversationId(),
      ref: z.string().optional(),
      parentUrl: z.url().max(2048).optional(),
      locale: z.string().max(35).optional(),
      timezone: z.string().max(64).optional(),
      accessToken: z.string().optional(),
      parentOrigin: z.string().optional(),
    }),
  )
export type CreateWebchatMessageRequest = z.infer<
  typeof createWebchatMessageRequest
>

export const deleteMessageRequest = z.object({
  id: z.string().min(1),
  createdAt: z.coerce.date(),
})
export type DeleteMessageRequest = z.infer<typeof deleteMessageRequest>

export const resendMessageRequest = z.object({
  id: zodBigintAsString().describe("Message id."),
  createdAt: z.coerce.date(),
})
export type ResendMessageRequest = z.infer<typeof resendMessageRequest>

export const editMessageRequest = z.object({
  messageId: zodBigintAsString().describe("Message id."),
  createdAt: z.coerce
    .date()
    .describe(
      "The message's createdAt timestamp, exactly as returned by `messages.list`. Required to locate the message.",
    ),
  newText: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .describe("Replacement message text."),
  newAttachmentPath: z
    .string()
    .optional()
    .describe("Path of a replacement attachment, if changing it."),
  newAttachmentPublicUrl: z
    .string()
    .optional()
    .describe("Public URL of the replacement attachment."),
  newAttachmentMimeType: z
    .string()
    .optional()
    .describe("MIME type of the replacement attachment."),
  newAttachmentName: z
    .string()
    .optional()
    .describe("Display name of the replacement attachment."),
  newAttachmentSize: z
    .number()
    .int()
    .optional()
    .describe("Size in bytes of the replacement attachment."),
  removeAttachment: z
    .boolean()
    .optional()
    .describe("Whether to remove the message's existing attachment entirely."),
})
export type EditMessageRequest = z.infer<typeof editMessageRequest>

export const sendFileMessageRequest = z.object({
  contactId: zodBigintAsString(),
  channel: channelTypes,
  file: z.file().refine((file) => file.size <= MAX_FILE_SIZE, {
    message: "Max image size is 5MB.",
  }),
})

export const sendFlowMessageRequest = z.object({
  contactId: zodBigintAsString(),
  channel: channelTypes,
  flowId: zodBigintAsString(),
})

export const changeMessageAttributesRequest = z.object({
  messageId: zodBigintAsString().describe("Message id."),
  createdAt: z.coerce
    .date()
    .describe(
      "The message's createdAt timestamp, exactly as returned by `messages.list`. Required to locate the message.",
    ),
  liked: z
    .boolean()
    .optional()
    .describe("Whether the message should be marked liked."),
  hidden: z
    .boolean()
    .optional()
    .describe("Whether the message should be hidden."),
})
export type ChangeMessageAttributesRequest = z.infer<
  typeof changeMessageAttributesRequest
>

export const developerAccessTokenCreateMessageRequest =
  createMessageRequest.and(
    z.object({
      channel: channelTypes,
    }),
  )
