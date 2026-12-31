import {
  type Context,
  type FileType,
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
import { getInstagramGraphClient } from "../lib/http-client"
import type {
  InstagramAttachment,
  InstagramAuthValue,
  InstagramMessageAttachment,
  InstagramSendMessageResponse,
} from "../schema"

export const uploadAttachment = (
  auth: InstagramAuthValue,
  url: string,
  type: FileType,
): Promise<InstagramSendMessageResponse> => {
  const endpoint = `${auth.metadata.version}/${auth.metadata.pageId}/message_attachments`

  return rescue(endpoint, () =>
    getInstagramGraphClient(auth).post<InstagramSendMessageResponse>(endpoint, {
      headers: {
        Authorization: `Bearer ${auth.tokens.accessToken}`,
      },
      json: {
        platform: "instagram",
        message: {
          attachment: {
            type,
            payload: {
              url,
              is_reusable: true,
            } as InstagramMessageAttachment["payload"],
          },
        },
      },
    }),
  )
}

export const getMessageAttachmentEntity = async ({
  ctx,
  attachment,
}: {
  ctx: Context<InstagramAuthValue>
  attachment: InstagramAttachment
}): Promise<IncomingAttachment | undefined> => {
  if (!attachment.payload.url) {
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
      `Failed to download attachment (status ${response.status} ${response.statusText}): ${attachment.payload.url}`,
    )
  }

  const mimeType = response.headers.get("content-type") ?? "image/png"
  const fileType = guessFileTypeFromMimeType(mimeType)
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
