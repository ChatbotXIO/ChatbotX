import type { ContactHandlers, IncomingContact } from "@chatbotx.io/sdk"
import type { API, TikTokUser } from "tca-js"
import { withTiktokApi } from "../lib/with-api"
import type { TiktokPersonalAuthValue } from "../schema"

const nonEmpty = (value: string | undefined | null): string | undefined =>
  value?.trim() ? value.trim() : undefined

export const fetchTiktokUser = async (
  api: API,
  uid: string,
): Promise<TikTokUser | undefined> => {
  const users = await api.getUsers([uid])
  return users.find((user) => user.uid === uid) ?? users[0]
}

export const toIncomingContact = (
  sourceId: string,
  user: TikTokUser | undefined,
): IncomingContact => {
  const name = nonEmpty(user?.nickname) ?? nonEmpty(user?.uniqueId)
  const avatar = nonEmpty(user?.avatar)
  const username = nonEmpty(user?.uniqueId)
  return {
    sourceId,
    ...(name ? { firstName: name, displayName: name } : {}),
    ...(avatar ? { avatar } : {}),
    ...(username ? { sourceUsername: username } : {}),
  }
}

const getProfile: ContactHandlers<TiktokPersonalAuthValue>["getProfile"] =
  async ({ ctx, data: { sourceId } }) =>
    toIncomingContact(
      sourceId,
      await withTiktokApi(ctx, (api) => fetchTiktokUser(api, sourceId)),
    )

const getContactProfilePicUrl: ContactHandlers<TiktokPersonalAuthValue>["getContactProfilePicUrl"] =
  async ({ ctx, data: { sourceId } }) => {
    const user = await withTiktokApi(ctx, (api) =>
      fetchTiktokUser(api, sourceId),
    )
    return nonEmpty(user?.avatar) ?? null
  }

export const contactHandlers: Partial<
  ContactHandlers<TiktokPersonalAuthValue>
> = {
  getProfile,
  getContactProfilePicUrl,
}
