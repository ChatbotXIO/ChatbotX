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
import { logger } from "../lib/logger"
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

/**
 * Zalo's CDN can answer `200` with an empty body for a photo the webhook has
 * only just announced; the same URL serves the full image a moment later. So
 * an empty body is retried after these waits instead of being stored as a
 * 0-byte file (issue #1903).
 */
export const EMPTY_ATTACHMENT_RETRY_DELAYS_MS = [1000, 2000] as const

type DownloadedAttachment = { bytes: ArrayBuffer; mimeType: string }

const waitFor = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds))

/**
 * Domains Zalo serves attachments from. The URLs come from the webhook body,
 * so the OA access token is only sent to these hosts (or their subdomains)
 * over https; any other URL is still downloaded, but without the token.
 */
const ZALO_ATTACHMENT_DOMAINS = [
  "zdn.vn",
  "zadn.vn",
  "zalo.me",
  "zaloapp.com",
] as const

export const isZaloAttachmentHost = (url: string): boolean => {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== "https:") {
    return false
  }
  const hostname = parsed.hostname.toLowerCase()
  return ZALO_ATTACHMENT_DOMAINS.some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
  )
}

const buildAttachmentRequestHeaders = (
  url: string,
  accessToken: string,
): Record<string, string> => {
  const headers: Record<string, string> = {
    "User-Agent": "Mozilla/5.0 (compatible; ChatbotX/1.0)",
  }
  if (isZaloAttachmentHost(url)) {
    headers.Authorization = `Bearer ${accessToken}`
  }
  return headers
}

const fetchAttachmentBytes = async (
  url: string,
  accessToken: string,
): Promise<DownloadedAttachment> => {
  const response = await fetch(url, {
    headers: buildAttachmentRequestHeaders(url, accessToken),
  })

  if (!response.ok) {
    throw new ZaloException(`Failed to fetch attachment: ${response.status}`)
  }

  return {
    bytes: await response.arrayBuffer(),
    mimeType: response.headers.get("content-type") ?? "image/png",
  }
}

const fetchNonEmptyAttachment = async (
  url: string,
  accessToken: string,
): Promise<DownloadedAttachment | null> => {
  const downloaded = await fetchAttachmentBytes(url, accessToken)
  if (downloaded.bytes.byteLength > 0) {
    return downloaded
  }

  for (const delay of EMPTY_ATTACHMENT_RETRY_DELAYS_MS) {
    await waitFor(delay)
    const retried = await fetchAttachmentBytes(url, accessToken)
    if (retried.bytes.byteLength > 0) {
      return retried
    }
  }

  return null
}

/**
 * `thumbnailUrl` is passed for photos only: a photo's thumbnail is the same
 * picture, smaller, while a video's is just a still frame.
 */
const downloadAttachment = async ({
  url,
  thumbnailUrl,
  accessToken,
}: {
  url: string
  thumbnailUrl: string | undefined
  accessToken: string
}): Promise<DownloadedAttachment> => {
  const downloaded = await fetchNonEmptyAttachment(url, accessToken)
  if (downloaded) {
    return downloaded
  }

  if (thumbnailUrl && thumbnailUrl !== url) {
    logger.warn("Zalo photo download stayed empty; storing its thumbnail")
    const thumbnail = await fetchAttachmentBytes(thumbnailUrl, accessToken)
    if (thumbnail.bytes.byteLength > 0) {
      return thumbnail
    }
  }

  throw new ZaloException("Attachment download returned an empty body")
}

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

    const isPhotoMessage = attachment.type === "image"
    const downloaded = await downloadAttachment({
      url: attachment.payload.url,
      thumbnailUrl: isPhotoMessage ? attachment.payload.thumbnail : undefined,
      accessToken: ctx.auth.tokens.accessToken,
    })

    const stored = await storeIncomingImage({
      uploader: ctx.uploader,
      key: `${getMediaStoragePrefix(ctx)}/${createId()}`,
      bytes: downloaded.bytes,
      mimeType: downloaded.mimeType,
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
  /** The name the customer sees on a file; without it Zalo gets an unnamed blob. */
  fileName?: string,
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
    form.append(
      "file",
      new Blob([uint8], { type: contentType }),
      ...(fileName ? [fileName] : []),
    )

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
