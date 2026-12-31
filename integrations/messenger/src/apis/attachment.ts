import type { FileType } from "@chatbotx.io/sdk"
import {
  type Context,
  getMediaStoragePrefix,
  guessFileTypeFromMimeType,
  type IncomingAttachment,
} from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import { META_MEDIA_HOSTS } from "@chatbotx.io/utils/live-media"
import {
  readChannelMediaBytes,
  requestProviderMedia,
} from "@chatbotx.io/utils/net/channel-media"
import {
  storeIncomingImage,
  toStoredMediaFields,
} from "@chatbotx.io/utils/store-incoming-image"
import { rescue } from "../exception"
import { facebookAttachmentClient } from "../lib/http-client"
import type {
  FacebookMessageAttachment,
  FacebookSendMessageResponse,
  MessengerAttachment,
  MessengerAuthValue,
} from "../schema"

export const uploadAttachment = (
  auth: MessengerAuthValue,
  url: string,
  type: FileType,
): Promise<FacebookSendMessageResponse> => {
  const endpoint = `${auth.metadata.version}/me/message_attachments`

  return rescue(endpoint, () =>
    facebookAttachmentClient.post<FacebookSendMessageResponse>(endpoint, {
      headers: {
        Authorization: `Bearer ${auth.tokens.accessToken}`,
      },
      json: {
        message: {
          attachment: {
            type,
            payload: {
              is_reusable: true,
              url,
            } as FacebookMessageAttachment["payload"],
          },
        },
      },
    }),
  )
}

export const getMessageAttachmentEntity = async ({
  ctx,
  attachment,
  requireMedia = false,
}: {
  ctx: Context<MessengerAuthValue>
  attachment: MessengerAttachment
  // Rejects a non image/video response (e.g. an HTML landing page) before it
  // is uploaded to storage.
  requireMedia?: boolean
}): Promise<IncomingAttachment | undefined> => {
  if (!attachment.payload?.url) {
    throw new Error("No attachment URL found")
  }
  const response = await requestProviderMedia({
    accessToken: ctx.auth.tokens.accessToken,
    fail: (failure, cause) =>
      new Error(`Failed to download attachment: ${failure}`, { cause }),
    hosts: META_MEDIA_HOSTS,
    url: attachment.payload.url as string,
  })
  if (!(response.ok && response.body)) {
    response.body?.cancel().catch(() => undefined)
    throw new Error(
      `Failed to download attachment (status ${response.status} ${response.statusText}): ${attachment.payload?.url}`,
    )
  }

  const mimeType = response.headers.get("content-type") ?? "image/png"
  const fileType = guessFileTypeFromMimeType(mimeType)
  if (requireMedia && fileType !== "image" && fileType !== "video") {
    response.body?.cancel().catch(() => undefined)
    throw new Error(
      `Attachment is not an image or video (${mimeType}): ${attachment.payload?.url}`,
    )
  }

  const isPhotoMessage = attachment.type === "image"
  const stored = await storeIncomingImage({
    uploader: ctx.uploader,
    key: `${getMediaStoragePrefix(ctx)}/${createId()}`,
    bytes: await readChannelMediaBytes(response),
    mimeType,
    profile: isPhotoMessage ? "media" : "original",
    acl: "public-read",
  })

  return {
    sourceId: createId(),
    isPhotoMessage,
    fileType,
    ...toStoredMediaFields(stored),
  }
}
