import { withCache } from "@chatbotx.io/redis"
import { rescue } from "../exception"
import { createTiktokBusinessClient } from "../lib/http-client"
import { logger } from "../lib/logger"
import type { BusinessApiResponse } from "../schema"

type CapabilityInfo = {
  capability_type?: string
  capability_result?: boolean
}

type CapabilitiesResult = {
  capability_infos?: CapabilityInfo[]
}

/** How long a conversation's answer is kept: TikTok's own answer rarely changes within a day. */
const IMAGE_SEND_CACHE_TTL_SECONDS = 24 * 60 * 60

/**
 * Whether TikTok accepts images in this conversation, from
 * `business/message/capabilities/get/` (`IMAGE_SEND`); `undefined` when TikTok
 * does not say, which the caller treats as allowed (Chatwoot does the same,
 * PR 13643). Some conversations, such as those with an account that never
 * enabled images, answer false.
 */
const fetchImageSendCapability = (
  accessToken: string,
  businessId: string,
  conversationId: string,
): Promise<boolean | undefined> =>
  rescue("business/message/capabilities/get", async () => {
    const client = createTiktokBusinessClient(accessToken)
    const response = await client.get<BusinessApiResponse<CapabilitiesResult>>(
      "business/message/capabilities/get/",
      {
        searchParams: {
          business_id: businessId,
          conversation_id: conversationId,
          conversation_type: "SINGLE",
          capability_types: JSON.stringify(["IMAGE_SEND"]),
        },
      },
    )
    if (response.code !== 0) {
      return
    }
    return response.data?.capability_infos?.find(
      (info) => info.capability_type === "IMAGE_SEND",
    )?.capability_result
  })

/**
 * The answer is cached for a day per conversation in Redis (a shared store with
 * a TTL, never process memory: there are many conversations). A call that fails
 * or an answer that is unknown is not cached and does not block the send.
 */
export const isImageSendAllowed = async (
  accessToken: string,
  businessId: string,
  conversationId: string,
): Promise<boolean> => {
  try {
    const result = await withCache(
      `tiktok:image-send:${businessId}:${conversationId}`,
      () => fetchImageSendCapability(accessToken, businessId, conversationId),
      { ttl: IMAGE_SEND_CACHE_TTL_SECONDS },
    )
    return result !== false
  } catch (error) {
    logger.warn(
      { err: error, conversationId },
      "TikTok image capability check failed; sending the image anyway",
    )
    return true
  }
}
