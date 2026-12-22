import type { Context, IncomingContact } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import { fetchMediaWithLimits } from "@chatbotx.io/utils/media-download"
import { storeIncomingImage } from "@chatbotx.io/utils/store-incoming-image"
import { rescue } from "../exception"
import { getInstagramGraphClient } from "../lib/http-client"
import { logger } from "../lib/logger"
import type { InstagramAuthValue, InstagramUserProfile } from "../schema"

const fetchUserProfile = async ({
  ctx,
  psid,
}: {
  ctx: Context<InstagramAuthValue>
  psid: string
}): Promise<InstagramUserProfile> => {
  // Auth in the Authorization header, not the query string — a query token
  // leaks through the request URL captured on HTTP-client errors and logs.
  const queries = new URLSearchParams({
    fields: "id,name,username,profile_pic",
  })
  return await getInstagramGraphClient(ctx.auth).get<InstagramUserProfile>(
    `${ctx.auth.metadata.version}/${psid}?${queries.toString()}`,
    { headers: { Authorization: `Bearer ${ctx.auth.tokens.accessToken}` } },
  )
}

export const getUserProfile = ({
  ctx,
  psid,
  includeAvatar = true,
}: {
  ctx: Context<InstagramAuthValue>
  psid: string
  includeAvatar?: boolean
}): Promise<IncomingContact> => {
  const endpoint = `${ctx.auth.metadata.version}/${psid}`

  return rescue(endpoint, async () => {
    const response = await fetchUserProfile({ ctx, psid })

    const result: IncomingContact = {
      sourceId: psid,
      firstName: response.name,
      ...(response.name ? { displayName: response.name } : {}),
      // Persisted so `@handle` mentions inside a comment can be resolved back
      // to a known contact — Instagram gives no tagged-user ids, only handles.
      sourceUsername: response.username,
    }

    if (includeAvatar && response.profile_pic) {
      try {
        result.avatar = await getUserProfilePicture({
          ctx,
          pictureUrl: response.profile_pic,
        })
      } catch (error) {
        logger.error(error, "getUserProfilePicture error")
      }
    }

    return result
  })
}

export const getContactProfilePicUrl = ({
  ctx,
  psid,
}: {
  ctx: Context<InstagramAuthValue>
  psid: string
}): Promise<string | null> => {
  const endpoint = `${ctx.auth.metadata.version}/${psid}`
  return rescue(endpoint, async () => {
    const response = await fetchUserProfile({ ctx, psid })
    return response.profile_pic ?? null
  })
}

export const getUserProfilePicture = async ({
  ctx,
  pictureUrl,
}: {
  ctx: Context<InstagramAuthValue>
  pictureUrl: string
}): Promise<string | undefined> => {
  const media = await fetchMediaWithLimits(pictureUrl, {
    headers: {
      Authorization: `Bearer ${ctx.auth.tokens.accessToken}`,
      "User-Agent": "node",
    },
  })
  if (!media) {
    return
  }
  const stored = await storeIncomingImage({
    uploader: ctx.uploader,
    key: `${ctx.storagePrefix}/avatars/${createId()}`,
    bytes: Buffer.from(media.bytes),
    mimeType: media.mimeType,
    profile: "avatar",
    acl: "public-read",
  })

  return stored.originPath
}
