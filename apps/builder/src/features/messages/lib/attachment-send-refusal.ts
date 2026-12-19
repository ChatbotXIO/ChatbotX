import { attachmentUploadInvalidDataSchema } from "@chatbotx.io/database/partials"
import { z } from "zod"

const attachmentSendRefusalResultSchema = z.union([
  z.object({ attachmentUploadInvalid: attachmentUploadInvalidDataSchema }),
  z.object({
    sendRefused: z.object({ message: z.string() }),
  }),
])

export type AttachmentSendRefusal = z.infer<
  typeof attachmentSendRefusalResultSchema
>

/**
 * The typed refusals `createMessageAction` returns (not throws) for a send that
 * carries `attachments`: an upload that cannot be used, or any other answer of
 * the server that proves no message was created (a 4xx). The composer decides
 * from them whether to retry, upload again or give the files back.
 */
export const readAttachmentSendRefusal = (
  data: unknown,
): AttachmentSendRefusal | undefined => {
  const parsed = attachmentSendRefusalResultSchema.safeParse(data)
  return parsed.success ? parsed.data : undefined
}
