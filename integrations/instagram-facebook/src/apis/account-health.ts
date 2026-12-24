import { isGraphReadPermissionError } from "@chatbotx.io/utils/graph-error"
import { DEFAULT_API_VERSION } from "../constants"
import { rescue } from "../exception"
import { mapToChannelError } from "../lib/error-mapper"
import { instagramGraphClient } from "../lib/http-client"

/**
 * The Instagram professional account linked to a Facebook Page, for a health
 * check: `GET /{ig-user-id}` with the Page token. Counters the token may not
 * read are dropped on a retry when refused.
 * Docs: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/get-started
 */
export type InstagramFacebookAccountHealthInfo = {
  id: string
  username?: string
  name?: string
  profile_picture_url?: string
  followers_count?: number
  media_count?: number
}

const BASE_FIELDS = ["id", "username", "name", "profile_picture_url"]
const EXTRA_FIELDS = ["followers_count", "media_count"]

export const getInstagramFacebookAccountHealthInfo = (props: {
  accessToken: string
  igId: string
  version?: string
}): Promise<InstagramFacebookAccountHealthInfo> => {
  const { accessToken, igId, version = DEFAULT_API_VERSION } = props
  const endpoint = `${version}/${igId}`
  const read = (fields: string[]) =>
    rescue(endpoint, () =>
      instagramGraphClient.get<InstagramFacebookAccountHealthInfo>(endpoint, {
        headers: { Authorization: `Bearer ${accessToken}` },
        searchParams: { fields: fields.join(",") },
      }),
    )
  return read([...BASE_FIELDS, ...EXTRA_FIELDS]).catch((error: unknown) => {
    if (!isGraphReadPermissionError(mapToChannelError(error))) {
      throw error
    }
    return read(BASE_FIELDS)
  })
}
