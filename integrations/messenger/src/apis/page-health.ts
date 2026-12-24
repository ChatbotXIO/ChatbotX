import { isGraphReadPermissionError } from "@chatbotx.io/utils/graph-error"
import { DEFAULT_API_VERSION } from "../constants"
import { rescue } from "../exception"
import { mapToChannelError } from "../lib/error-mapper"
import { facebookGraphClient } from "../lib/http-client"

/**
 * What a Page says about itself for a health check. Fields the token may not
 * read (`followers_count`, `category` need Page Public Content/Metadata Access)
 * are left out of a retry when refused.
 * Docs: https://developers.facebook.com/docs/graph-api/reference/page/
 */
export type FacebookPageHealthInfo = {
  id: string
  name: string
  username?: string
  link?: string
  picture?: { data?: { url?: string } }
  followers_count?: number
  category?: string
  is_published?: boolean
  is_webhooks_subscribed?: boolean
}

const BASE_FIELDS = [
  "id",
  "name",
  "link",
  "picture{url}",
  "is_webhooks_subscribed",
]
const EXTRA_FIELDS = ["username", "followers_count", "category", "is_published"]

export const getFacebookPageHealthInfo = (props: {
  accessToken: string
  pageId: string
  version?: string
}): Promise<FacebookPageHealthInfo> => {
  const { accessToken, pageId, version = DEFAULT_API_VERSION } = props
  const endpoint = `${version}/${pageId}`
  const read = (fields: string[]) =>
    rescue(endpoint, () =>
      facebookGraphClient.get<FacebookPageHealthInfo>(endpoint, {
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
