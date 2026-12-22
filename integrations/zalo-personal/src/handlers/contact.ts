import type {
  ContactHandlers,
  ContactProfileSnapshot,
  IncomingContact,
} from "@chatbotx.io/sdk"
import type { API } from "zca-js"
import { withZaloApi } from "../lib/with-api"
import type { ZaloPersonalAuthValue } from "../schema"

type ZaloProfile = {
  displayName?: string
  zaloName?: string
  avatar?: string
  phoneNumber?: string
  gender?: number
  /** 1 when the profile is a friend of the logged-in account, 0 when not (zca-js `User.isFr`). */
  isFr?: number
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

const ZALO_FRIEND_FLAGS: Record<number, boolean | undefined> = {
  0: false,
  1: true,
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

/**
 * The one relationship fact `getUserInfo` carries: whether the contact is a
 * friend of the connected account. Zalo has no follower count or verified
 * badge, so the rest stay unknown. Any `isFr` other than 0 or 1 is unknown.
 */
const toProfileSnapshot = (
  profile: ZaloProfile | undefined,
): ContactProfileSnapshot => ({
  followsBusiness: ZALO_FRIEND_FLAGS[profile?.isFr ?? -1] ?? null,
  businessFollowsContact: null,
  accountVerified: null,
  followerCount: null,
})

const toIncomingContact = (
  sourceId: string,
  profile: ZaloProfile | undefined,
): IncomingContact => {
  const gender = ZALO_GENDERS[profile?.gender ?? -1]
  const name = nonEmpty(profile?.displayName ?? profile?.zaloName)
  const avatar = nonEmpty(profile?.avatar)
  const phoneNumber = nonEmpty(profile?.phoneNumber)
  return {
    sourceId,
    ...(name ? { firstName: name, displayName: name } : {}),
    ...(avatar ? { avatar } : {}),
    ...(phoneNumber ? { phoneNumber } : {}),
    ...(gender ? { gender } : {}),
  }
}

const getProfile: ContactHandlers<ZaloPersonalAuthValue>["getProfile"] =
  async ({ ctx, data: { sourceId, includeProfileSnapshot } }) => {
    const profile = await withZaloApi(ctx, (api) =>
      fetchZaloProfile(api, sourceId),
    )
    return {
      ...toIncomingContact(sourceId, profile),
      // From the same getUserInfo answer: no extra request.
      ...(includeProfileSnapshot
        ? { profileSnapshot: toProfileSnapshot(profile) }
        : {}),
    }
  }

const getProfileSnapshot: NonNullable<
  ContactHandlers<ZaloPersonalAuthValue>["getProfileSnapshot"]
> = async ({ ctx, data: { sourceId } }) =>
  toProfileSnapshot(
    await withZaloApi(ctx, (api) => fetchZaloProfile(api, sourceId)),
  )

/** Users per `getUserInfo` call when many profiles are read at once. */
const PROFILE_BATCH = 50

/**
 * The contacts for many Zalo users, read in batches (the old message sync
 * creates a contact per person it finds). A user Zalo returns no profile for
 * still gets a contact with only the id.
 */
export const fetchZaloPersonalContacts = async (
  auth: ZaloPersonalAuthValue,
  uids: string[],
): Promise<Map<string, IncomingContact>> => {
  const contacts = new Map<string, IncomingContact>()
  const unique = [...new Set(uids)]
  for (let start = 0; start < unique.length; start += PROFILE_BATCH) {
    const batch = unique.slice(start, start + PROFILE_BATCH)
    const info = await withZaloApi({ auth }, (api) => api.getUserInfo(batch))
    for (const uid of batch) {
      contacts.set(
        uid,
        toIncomingContact(uid, pickProfile(info?.changed_profiles, uid)),
      )
    }
  }
  return contacts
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
    getProfileSnapshot,
    getContactProfilePicUrl,
  }
