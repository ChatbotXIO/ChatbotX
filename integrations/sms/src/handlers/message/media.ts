import { readBodyWithLimit } from "@chatbotx.io/filesystem/bounded-fetch"
import {
  type Context,
  getMediaStoragePrefix,
  type IncomingAttachment,
  type IncomingFileType,
} from "@chatbotx.io/sdk"
import { type TwilioCreds, twilioAuthHeader } from "@chatbotx.io/twilio"
import { createId } from "@chatbotx.io/utils"
import {
  storeIncomingImage,
  toStoredMediaFields,
} from "@chatbotx.io/utils/store-incoming-image"
import { logger } from "../../lib/logger"
import type { SmsAuthValue, SmsInboundPayload } from "../../schema"

/** Twilio caps an MMS at 5 MB per message; allow some headroom. */
const MAX_MEDIA_BYTES = 10 * 1024 * 1024

/**
 * One deadline for a whole attachment: the Twilio request, the CDN redirect
 * and reading the body (the signal also aborts the body stream), so a stalled
 * download cannot hold the inbound-message job.
 */
const MEDIA_DOWNLOAD_TIMEOUT_MS = 30_000

const fileTypeOf = (contentType: string): IncomingFileType => {
  if (contentType === "image/gif") {
    return "gif"
  }
  const kind = contentType.split("/")[0]
  if (kind === "image" || kind === "video" || kind === "audio") {
    return kind
  }
  return "file"
}

/**
 * Twilio serves MMS media from `api.twilio.com` (the Message Media resource
 * URI, which may redirect to a signed CDN URL). The Basic-auth header is only
 * ever sent to that host over https, so a forged `MediaUrl` cannot leak the
 * account credentials or point the request at an internal address.
 */
const TWILIO_MEDIA_HOSTS: ReadonlySet<string> = new Set(["api.twilio.com"])

const isTwilioMediaUrl = (raw: string): boolean => {
  try {
    const url = new URL(raw)
    return url.protocol === "https:" && TWILIO_MEDIA_HOSTS.has(url.hostname)
  } catch {
    return false
  }
}

const MAX_REDIRECT_STATUS = 399

/**
 * Authenticated GET to Twilio without following redirects. A redirect (to the
 * media CDN) is followed once, only to an https URL and without the
 * Authorization header.
 */
async function fetchTwilioMedia(
  url: string,
  creds: TwilioCreds,
  signal: AbortSignal,
): Promise<Response> {
  const res = await fetch(url, {
    headers: { authorization: twilioAuthHeader(creds) },
    redirect: "manual",
    signal,
  })
  if (res.status < 300 || res.status > MAX_REDIRECT_STATUS) {
    return res
  }
  const location = res.headers.get("location")
  let target: URL
  try {
    target = new URL(location ?? "", url)
  } catch {
    throw new Error("Twilio media redirect has an invalid location")
  }
  if (target.protocol !== "https:") {
    throw new Error("Twilio media redirect is not https")
  }
  return await fetch(target, { redirect: "manual", signal })
}

async function downloadOne(
  ctx: Context<SmsAuthValue>,
  creds: TwilioCreds,
  media: SmsInboundPayload["media"][number],
  messageSid: string,
  index: number,
): Promise<IncomingAttachment> {
  if (!isTwilioMediaUrl(media.url)) {
    throw new Error("Media URL is not an https api.twilio.com URL")
  }
  const res = await fetchTwilioMedia(
    media.url,
    creds,
    AbortSignal.timeout(MEDIA_DOWNLOAD_TIMEOUT_MS),
  )
  if (!res.ok) {
    throw new Error(`Twilio media download failed with status ${res.status}`)
  }
  const bytes = await readBodyWithLimit(
    res,
    MAX_MEDIA_BYTES,
    (max) => new Error(`Twilio media exceeds ${max} bytes`),
  )
  const mimeType = media.contentType || "application/octet-stream"
  const fileType = fileTypeOf(mimeType)
  const stored = await storeIncomingImage({
    uploader: ctx.uploader,
    key: `${getMediaStoragePrefix(ctx)}/${createId()}`,
    bytes,
    mimeType,
    profile: fileType === "image" ? "media" : "original",
    acl: "public-read",
  })
  return {
    sourceId: `${messageSid}:${index}`,
    fileType,
    ...(fileType === "image" ? { isPhotoMessage: true } : {}),
    ...toStoredMediaFields(stored),
  }
}

/**
 * Re-hosts each MMS attachment in our storage. One failed download is logged
 * and skipped so the message text still stores.
 */
export async function downloadSmsMedia(
  ctx: Context<SmsAuthValue>,
  creds: TwilioCreds,
  payload: SmsInboundPayload,
): Promise<IncomingAttachment[]> {
  const results = await Promise.all(
    payload.media.map(async (media, index) => {
      try {
        return await downloadOne(ctx, creds, media, payload.messageSid, index)
      } catch (error) {
        logger.warn(
          { err: error, messageSid: payload.messageSid, index },
          "SMS media download failed; skipping attachment",
        )
        return null
      }
    }),
  )
  return results.filter(
    (attachment): attachment is IncomingAttachment => attachment !== null,
  )
}
