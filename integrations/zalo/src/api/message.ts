import {
  type Context,
  getMediaStoragePrefix,
  guessFileTypeFromMimeType,
  type IncomingAttachment,
} from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import {
  storeIncomingImage,
  toStoredMediaFields,
} from "@chatbotx.io/utils/store-incoming-image"
import imageSize from "image-size"
import { ZALO_API_ENDPOINTS } from "../constants"
import { handleZaloError, ZaloException } from "../lib/exception"
import { ZaloHttpClient } from "../lib/http-client"
import type { ZaloAuthValue } from "../schema/definition"
import type {
  MessageAttachment,
  UploadAttachmentResponse,
  ZaloSendMessageRequest,
  ZaloSendMessageResponse,
} from "../schema/webhook"

export const sendMessageToZaloOA = (
  auth: ZaloAuthValue,
  payload: ZaloSendMessageRequest,
): Promise<ZaloSendMessageResponse> =>
  handleZaloError("Send message", async () => {
    const client = ZaloHttpClient.createAuthenticatedClient(
      auth.tokens.accessToken,
    )

    return await client.post<ZaloSendMessageResponse>(
      ZALO_API_ENDPOINTS.OA.SEND_MESSAGE,
      {
        json: payload,
      },
    )
  })

export const getMessageAttachmentEntity = ({
  ctx,
  attachment,
}: {
  ctx: Context<ZaloAuthValue>
  attachment: MessageAttachment
}): Promise<IncomingAttachment | undefined> =>
  handleZaloError("Get message attachment", async () => {
    if (!attachment.payload.url) {
      throw new ZaloException("No attachment URL found")
    }

    const headers = {
      Authorization: `Bearer ${ctx.auth.tokens.accessToken}`,
      "User-Agent": "Mozilla/5.0 (compatible; ChatbotX/1.0)",
    }

    // The CDN can answer an empty 200 right after the webhook fires, before the
    // photo is ready: retry a few times and never store an empty file.
    let bytes: ArrayBuffer | undefined
    let declaredMimeType = "image/png"
    let lastError: unknown
    for (const delayMs of [0, 1000, 2000]) {
      if (delayMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, delayMs))
      }
      try {
        const response = await fetch(attachment.payload.url, { headers })

        if (!response.ok) {
          throw new ZaloException(
            `Failed to fetch attachment: ${response.status}`,
          )
        }

        if (!response.body) {
          throw new ZaloException("No response body received")
        }

        bytes = await response.arrayBuffer()
        if (bytes.byteLength > 0) {
          declaredMimeType =
            response.headers.get("content-type") ?? declaredMimeType
          break
        }
        bytes = undefined
        lastError = new ZaloException("Attachment body is empty")
      } catch (error) {
        lastError = error
      }
    }

    if (!bytes) {
      throw lastError instanceof Error
        ? lastError
        : new ZaloException("Attachment body is empty")
    }

    const isPhotoMessage = attachment.type === "image"
    const stored = await storeIncomingImage({
      uploader: ctx.uploader,
      key: `${getMediaStoragePrefix(ctx)}/${createId()}`,
      bytes,
      mimeType: declaredMimeType,
      profile: isPhotoMessage ? "media" : "original",
      acl: "public-read",
    })

    return {
      sourceId: createId(),
      isPhotoMessage,
      fileType: guessFileTypeFromMimeType(stored.mimeType),
      ...toStoredMediaFields(stored),
    }
  })

export const uploadAttachment = (
  auth: ZaloAuthValue,
  uploadType: "image" | "file" | "gif",
  url: string,
): Promise<UploadAttachmentResponse> =>
  handleZaloError("Upload attachment", async () => {
    const response = await fetch(url)

    if (!response.ok) {
      throw new ZaloException(`Failed to fetch file: ${response.status}`)
    }

    const contentType = response.headers.get("content-type")
    if (!contentType) {
      throw new ZaloException("No content-type header received")
    }

    const buffer = await response.arrayBuffer()
    const imageProperties: { width?: number; height?: number } = {}
    if (contentType?.startsWith("image/")) {
      const dimensions = imageSize(new Uint8Array(buffer))
      imageProperties.width = dimensions.width
      imageProperties.height = dimensions.height
    }

    const uint8 = new Uint8Array(buffer)

    const form = new FormData()
    form.append("file", new Blob([uint8], { type: contentType }))

    const client = ZaloHttpClient.createAuthenticatedClient(
      auth.tokens.accessToken,
    )

    let endpoint = ""
    switch (uploadType) {
      case "image":
        endpoint = ZALO_API_ENDPOINTS.OA.UPLOAD_IMAGE
        break
      case "file":
        endpoint = ZALO_API_ENDPOINTS.OA.UPLOAD_FILE
        break
      case "gif":
        endpoint = ZALO_API_ENDPOINTS.OA.UPLOAD_GIF
        break
      default:
        throw new ZaloException("Invalid upload type")
    }

    const result = await client.post<UploadAttachmentResponse>(endpoint, {
      body: form,
      headers: {
        "Content-Type": undefined,
      },
    })

    if (result.error && result.error !== 0) {
      throw new ZaloException(
        result.message || "Zalo OA upload file failed",
        undefined,
        result.error,
        undefined,
        undefined,
        { response: { error: result } },
      )
    }

    return {
      ...result,
      ...imageProperties,
    }
  })
