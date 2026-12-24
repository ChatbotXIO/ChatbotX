import { isGraphReadPermissionError } from "@chatbotx.io/utils/graph-error"
import { DEFAULT_API_VERSION } from "../constants"
import { rescue } from "../exception"
import { mapToChannelError } from "../lib/error-mapper"
import {
  getInstagramAccountNode,
  getInstagramGraphClient,
} from "../lib/http-client"
import type { InstagramAuthValue } from "../schema"

/**
 * The professional account behind an Instagram token, for a health check:
 * `GET /me` on graph.instagram.com (Instagram Login), or `GET /{ig-user-id}`
 * on graph.facebook.com (unified login). Counters the token may not read are
 * dropped on a retry when refused.
 * Docs: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/get-started
 */
export type InstagramAccountHealthInfo = {
  id?: string
  user_id?: string
  username?: string
  name?: string
  account_type?: string
  profile_picture_url?: string
  followers_count?: number
  media_count?: number
}

const BASE_FIELDS = ["id", "username", "name", "profile_picture_url"]
const EXTRA_FIELDS = ["followers_count", "media_count"]
/** Only Instagram Login's `/me` documents these two. */
const DIRECT_ONLY_FIELDS = ["user_id", "account_type"]

export const getInstagramAccountHealthInfo = (
  auth: Pick<InstagramAuthValue, "metadata" | "tokens">,
): Promise<InstagramAccountHealthInfo> => {
  const version = auth.metadata.version ?? DEFAULT_API_VERSION
  const endpoint = `${version}/${getInstagramAccountNode(auth)}`
  const client = getInstagramGraphClient(auth)
  const base =
    auth.metadata.loginType === "unified"
      ? BASE_FIELDS
      : [...BASE_FIELDS, ...DIRECT_ONLY_FIELDS]
  const read = (fields: string[]) =>
    rescue(endpoint, () =>
      client.get<InstagramAccountHealthInfo>(endpoint, {
        headers: { Authorization: `Bearer ${auth.tokens.accessToken}` },
        searchParams: { fields: fields.join(",") },
      }),
    )
  return read([...base, ...EXTRA_FIELDS]).catch((error: unknown) => {
    if (!isGraphReadPermissionError(mapToChannelError(error))) {
      throw error
    }
    return read(base)
  })
}
