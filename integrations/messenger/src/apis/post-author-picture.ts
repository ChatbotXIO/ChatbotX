import { DEFAULT_API_VERSION } from "../constants"
import {
  type ChannelErrorSource,
  MessengerException,
  rescue,
} from "../exception"
import { facebookGraphClient } from "../lib/http-client"

type UserPictureResponse = {
  picture?: { data?: { is_silhouette?: boolean; url?: string } }
}

type ApplicationLogoResponse = { logo_url?: string }

/**
 * Graph's answer when `picture` is asked of an Application: "(#12) Application
 * picture edge is deprecated for versions v4.0 and higher". An App is the usual
 * `admin_creator` of a post published from a third-party tool.
 */
const APPLICATION_PICTURE_DEPRECATED_CODE = 12

const isApplicationPictureError = (error: ChannelErrorSource): boolean =>
  Number(error.code) === APPLICATION_PICTURE_DEPRECATED_CODE

/**
 * The picture URL of a Page post's creator (`admin_creator`: a User, a
 * BusinessUser or an Application). A person's `picture` is read first; an App
 * has none (Graph answers error 12), so its `logo_url` is used instead. The URL
 * is temporary (signed, it expires), so callers must re-host the image. The
 * token goes in the Authorization header, never the query string. Returns
 * `null` when the creator has no picture (a silhouette counts as none).
 * Docs: https://developers.facebook.com/docs/graph-api/reference/user/picture/
 * and https://developers.facebook.com/docs/graph-api/reference/application/
 */
export const fetchFacebookPostAuthorPictureUrl = async (props: {
  accessToken: string
  authorId: string
  version?: string
}): Promise<string | null> => {
  const { accessToken, authorId, version = DEFAULT_API_VERSION } = props
  const endpoint = `${version}/${authorId}`
  const headers = { Authorization: `Bearer ${accessToken}` }

  try {
    return await rescue(endpoint, async () => {
      const response = await facebookGraphClient.get<UserPictureResponse>(
        endpoint,
        {
          headers,
          searchParams: { fields: "picture.type(large)" },
          isExpectedError: isApplicationPictureError,
        },
      )
      const picture = response.picture?.data
      return picture?.is_silhouette ? null : picture?.url || null
    })
  } catch (error) {
    if (
      !(error instanceof MessengerException && isApplicationPictureError(error))
    ) {
      throw error
    }
  }
  return await rescue(endpoint, async () => {
    const response = await facebookGraphClient.get<ApplicationLogoResponse>(
      endpoint,
      { headers, searchParams: { fields: "logo_url" } },
    )
    return response.logo_url || null
  })
}
