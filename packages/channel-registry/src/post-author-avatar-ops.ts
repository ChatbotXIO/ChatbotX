import type {
  AvatarPublisherKey,
  PostAuthorAvatarOps,
} from "@chatbotx.io/business"
import { fetchFacebookPostAuthorPictureUrl } from "@chatbotx.io/integration-messenger/apis/post-author-picture"

type PostAuthorPictureFetcher = (input: {
  accessToken: string
  authorExternalId: string
}) => Promise<string | null>

/**
 * The networks that report a post creator (`POST_CHANNEL_CAPABILITIES[*].author`)
 * and how their creator picture is read. A network that is not listed has no
 * creator pictures.
 */
const POST_AUTHOR_PICTURE_FETCHERS: Partial<
  Record<AvatarPublisherKey, PostAuthorPictureFetcher>
> = {
  facebook: ({ accessToken, authorExternalId }) =>
    fetchFacebookPostAuthorPictureUrl({
      accessToken,
      authorId: authorExternalId,
    }),
}

/**
 * The network call behind a post creator's picture, for the on-view route and
 * the worker job. Returns a temporary URL the caller re-hosts; the token is
 * only ever passed to the network call, in an Authorization header.
 */
export const createPostAuthorAvatarOps = (): PostAuthorAvatarOps => ({
  fetchPictureUrl: ({ accessToken, authorExternalId, publisherKey }) => {
    const fetchPicture = POST_AUTHOR_PICTURE_FETCHERS[publisherKey]
    return fetchPicture
      ? fetchPicture({ accessToken, authorExternalId })
      : Promise.resolve(null)
  },
})
