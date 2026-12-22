import type { ContactHandlers } from "@chatbotx.io/sdk"
import { getUserProfile, getUserProfileSnapshot } from "../api"
import type { ZaloAuthValue } from "../schema"

const getProfile: ContactHandlers<ZaloAuthValue>["getProfile"] = async ({
  ctx,
  data: { sourceId, includeAvatar, includeProfileSnapshot, requestTimeoutMs },
}) => {
  const profile = await getUserProfile({
    ctx,
    psid: sourceId,
    includeAvatar,
    includeProfileSnapshot,
    requestTimeoutMs,
  })
  return profile
}

const getProfileSnapshot: NonNullable<
  ContactHandlers<ZaloAuthValue>["getProfileSnapshot"]
> = ({ ctx, data: { sourceId } }) =>
  getUserProfileSnapshot({ ctx, psid: sourceId })

export const contactHandlers = {
  getProfile,
  getProfileSnapshot,
}
