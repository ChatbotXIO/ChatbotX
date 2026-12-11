import {
  PROFILE_FIELDS,
  profileFromAnswer,
  profileFromFailure,
} from "@chatbotx.io/integration-instagram/apis/profile"
import type { ChannelProfileResult } from "@chatbotx.io/utils/channel-profile"
import { DEFAULT_API_VERSION } from "../constants"
import { rescue } from "../exception"
import { mapToChannelError } from "../lib/error-mapper"
import { instagramGraphClient } from "../lib/http-client"

/**
 * The bio and website of an Instagram professional account linked to a
 * Facebook Page: `GET graph.facebook.com/{ig-user-id}?fields=biography,website`
 * with the Page token. A permission error is `noPermission`; an answer that
 * says a field is not available is "no facts"; a temporary error
 * or rate limit throws the mapped `ChannelError` so the job retries.
 * Docs: https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user
 */
export const getInstagramFacebookProfile = async (props: {
  accessToken: string
  igId: string
  version?: string
}): Promise<ChannelProfileResult> => {
  const { accessToken, igId, version = DEFAULT_API_VERSION } = props
  const endpoint = `${version}/${igId}`

  try {
    const raw = await rescue(endpoint, () =>
      instagramGraphClient.get<unknown>(endpoint, {
        headers: { Authorization: `Bearer ${accessToken}` },
        searchParams: { fields: PROFILE_FIELDS },
      }),
    )
    return profileFromAnswer(raw)
  } catch (error) {
    return profileFromFailure(mapToChannelError(error))
  }
}
