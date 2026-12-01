import type { ContactHandlers } from "@chatbotx.io/sdk"
import type { API } from "zca-js"
import { withZaloApi } from "../lib/with-api"
import type { ZaloPersonalAuthValue } from "../schema"

type ZaloProfile = {
  displayName?: string
  zaloName?: string
  avatar?: string
  phoneNumber?: string
  gender?: number
}

/** `getUserInfo` keys profiles by `<uid>_0`; older answers used the bare uid. */
export const pickProfile = (
  profiles: Record<string, unknown> | undefined,
  uid: string,
): ZaloProfile | undefined => {
  const profile = profiles?.[`${uid}_0`] ?? profiles?.[uid]
  return profile && typeof profile === "object"
    ? (profile as ZaloProfile)
    : undefined
}

/** Zalo's gender enum: 0 = male, 1 = female. */
const ZALO_GENDERS: Record<number, string | undefined> = {
  0: "male",
  1: "female",
}

const nonEmpty = (value: string | undefined): string | undefined =>
  value?.trim() ? value.trim() : undefined

export const fetchZaloProfile = async (
  api: API,
  uid: string,
): Promise<ZaloProfile | undefined> => {
  const info = await api.getUserInfo(uid)
  return pickProfile(info?.changed_profiles, uid)
}

const getProfile: ContactHandlers<ZaloPersonalAuthValue>["getProfile"] =
  async ({ ctx, data: { sourceId } }) => {
    const profile = await withZaloApi(ctx, (api) =>
      fetchZaloProfile(api, sourceId),
    )
    const gender = ZALO_GENDERS[profile?.gender ?? -1]
    return {
      sourceId,
      ...(nonEmpty(profile?.displayName ?? profile?.zaloName)
        ? { firstName: nonEmpty(profile?.displayName ?? profile?.zaloName) }
        : {}),
      ...(nonEmpty(profile?.avatar)
        ? { avatar: nonEmpty(profile?.avatar) }
        : {}),
      ...(nonEmpty(profile?.phoneNumber)
        ? { phoneNumber: nonEmpty(profile?.phoneNumber) }
        : {}),
      ...(gender ? { gender } : {}),
    }
  }

const getContactProfilePicUrl: ContactHandlers<ZaloPersonalAuthValue>["getContactProfilePicUrl"] =
  async ({ ctx, data: { sourceId } }) => {
    const profile = await withZaloApi(ctx, (api) =>
      fetchZaloProfile(api, sourceId),
    )
    return nonEmpty(profile?.avatar) ?? null
  }

export const contactHandlers: Partial<ContactHandlers<ZaloPersonalAuthValue>> =
  {
    getProfile,
    getContactProfilePicUrl,
  }
