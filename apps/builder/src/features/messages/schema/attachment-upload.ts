import { zodBigintAsString } from "@chatbotx.io/utils"
import { MAX_UPLOAD_FILE_BYTES } from "@chatbotx.io/utils/file-upload-limit"
import { INBOX_MAX_ATTACHMENTS } from "@chatbotx.io/utils/inbox-attachment-rules"
import { z } from "zod"

export const createAttachmentUploadRequest = z.object({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .describe(
      "File name with its extension, e.g. `price-list.pdf`. It is the name the customer sees and the name an email attachment gets.",
    ),
  mimeType: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .describe(
      "File MIME type, e.g. `image/png`, `application/pdf`. Use `application/octet-stream` when unknown. Send the `contentType` of the response with the PUT, not this value.",
    ),
  size: z
    .number()
    .int()
    .min(1)
    .max(MAX_UPLOAD_FILE_BYTES)
    .describe(
      "File size in bytes: at least 1 and at most 50 MB (`maxBytes` of the response). The server measures the uploaded object when you send, so a false size only moves the refusal later.",
    ),
})

export const createAttachmentUploadResponse = z.object({
  uploadId: z
    .string()
    .describe("Pass it as `attachments[].uploadId` of `messages.create`."),
  uploadUrl: z
    .string()
    .describe("Presigned URL: `PUT` the file bytes to it within 5 minutes."),
  contentType: z
    .string()
    .describe(
      "Send exactly this as the `Content-Type` of the PUT. It is the registered form of `mimeType` (`image/jpg` becomes `image/jpeg`): Meta rejects a file served with an unregistered type, and a different type answers `attachmentUploadInvalid` (`contentTypeMismatch`) when you send.",
    ),
  expiresAt: z.iso
    .datetime()
    .describe("When `uploadUrl` stops accepting the PUT."),
  maxBytes: z
    .number()
    .int()
    .describe("Largest file the upload takes, in bytes (50 MB)."),
})

const uploadAttachmentRef = z.strictObject({
  uploadId: zodBigintAsString().describe(
    "Id from `messages.createAttachmentUpload`, after its file was PUT to `uploadUrl`. One upload is used by at most one message.",
  ),
})

const mediaFileAttachmentRef = z.strictObject({
  mediaFileId: zodBigintAsString().describe(
    "File Manager file id (from `mediaLibrary.listFiles`). It is copied, so deleting it later does not break the message.",
  ),
})

/**
 * One ordered list of presigned uploads and File Manager files. Declared twice
 * in `createMessageRequest` (as a branch and as an optional field of the common
 * object), so an invalid list refuses the whole message instead of falling
 * through to the text-only branch and sending without its files.
 */
export const messageAttachmentsField = z
  .array(z.union([uploadAttachmentRef, mediaFileAttachmentRef]))
  .min(1)
  .max(INBOX_MAX_ATTACHMENTS)
  .refine(
    (items) => {
      const uploadIds = items.flatMap((item) =>
        "uploadId" in item ? [item.uploadId] : [],
      )
      return new Set(uploadIds).size === uploadIds.length
    },
    { message: "An `uploadId` can appear only once" },
  )
  .describe(
    "Files to send, 1 to 10, in this order: each `{ uploadId }` (a presigned upload: `messages.createAttachmentUpload`, then PUT the bytes, then send within 24 hours) or `{ mediaFileId }` (a File Manager file). Send it with or without `text`; it cannot be combined with `files`, `mediaFile`, `mediaFileId`, `mediaFileIds`, `products`, `channelPost` or `flowId`. Messenger, Instagram and Telegram group images ahead of other files; each other channel keeps the order. The channel's own limits apply (size and format per kind; Zalo OA takes images up to 1 MB, TikTok up to 3 MB, WhatsApp up to 5 MB): a file it cannot take refuses the whole message with a 422 `validation` naming the file and the limit, and nothing is sent. A private reply must be one message: text alone, images alone or one file. An upload that is missing, empty, over the limit, not the declared type or already used by a message answers `attachmentUploadInvalid` (422, `data.uploadId`, `data.reason`); `alreadyUsed` means the earlier message may have been sent. One message is created per call: to have each file succeed or fail on its own, send one file per call. Retrying callers should send the `Idempotency-Key` header.",
  )
