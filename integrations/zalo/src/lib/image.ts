import type { Context } from "@chatbotx.io/sdk"
import { createId } from "@chatbotx.io/utils"
import {
  readChannelMediaBytes,
  requestProviderMedia,
} from "@chatbotx.io/utils/net/channel-media"
import { storeIncomingImage } from "@chatbotx.io/utils/store-incoming-image"
import type { ZaloAuthValue } from "../schema/definition"
import { failZaloDownload, ZALO_ATTACHMENT_DOMAINS } from "./download"

export const fetchAndReuploadImage = async ({
  ctx,
  avatarUrl,
}: {
  ctx: Context<ZaloAuthValue>
  avatarUrl: string
}): Promise<string | undefined> => {
  const response = await requestProviderMedia({
    accessToken: ctx.auth.tokens.accessToken,
    fail: failZaloDownload,
    hosts: ZALO_ATTACHMENT_DOMAINS,
    url: avatarUrl,
  })
  if (!(response.ok && response.body)) {
    response.body?.cancel().catch(() => undefined)
    return
  }
  const stored = await storeIncomingImage({
    uploader: ctx.uploader,
    key: `${ctx.storagePrefix}/${createId()}`,
    bytes: await readChannelMediaBytes(response),
    mimeType: response.headers.get("content-type") ?? "image/png",
    profile: "avatar",
    acl: "public-read",
  })

  return stored.originPath
}
