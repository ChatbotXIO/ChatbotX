import { withTiktokApi } from "./lib/with-api"
import type { TiktokPersonalActions } from "./schema"

const nonEmpty = (value: string | undefined): string | null =>
  value?.trim() ? value.trim() : null

const verifySession: TiktokPersonalActions["verifySession"] = async ({
  auth,
}) =>
  await withTiktokApi({ auth }, (api) => {
    const { account } = api
    return Promise.resolve({
      tiktokUserId: String(api.getOwnId()),
      displayName:
        nonEmpty(account.screenName) ??
        nonEmpty(account.username) ??
        String(api.getOwnId()),
      username: nonEmpty(account.username),
      avatar: nonEmpty(account.avatar),
    })
  })

export const tiktokPersonalActions: TiktokPersonalActions = { verifySession }
