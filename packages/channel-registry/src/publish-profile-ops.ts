import { getInstagramProfile } from "@chatbotx.io/integration-instagram/apis/profile"
import { getInstagramFacebookProfile } from "@chatbotx.io/integration-instagram-facebook/apis/profile"
import { getFacebookPageProfile } from "@chatbotx.io/integration-messenger/apis/page-profile"
import type { ChannelProfileResult } from "@chatbotx.io/utils/channel-profile"
import type { PublisherKey } from "@chatbotx.io/utils/social-publisher"

export type ProfileReadInput = {
  accessToken: string
  externalId: string
  publisherKey: PublisherKey
}

type ProfileReader = (
  input: Pick<ProfileReadInput, "accessToken" | "externalId">,
) => Promise<ChannelProfileResult>

/** Only the channels whose profile can be read have an entry. */
const readers: Partial<Record<PublisherKey, ProfileReader>> = {
  facebook: ({ accessToken, externalId }) =>
    getFacebookPageProfile({ accessToken, pageId: externalId }),
  instagram: ({ accessToken }) => getInstagramProfile({ accessToken }),
  instagramFacebook: ({ accessToken, externalId }) =>
    getInstagramFacebookProfile({ accessToken, igId: externalId }),
}

/**
 * The channel call behind a destination's page facts. A channel with no
 * reader answers `unsupported`; a temporary error or rate limit throws so the
 * calling job retries; a missing read permission is `noPermission`.
 */
export const createPublishProfileOps = () => ({
  read: (
    input: ProfileReadInput,
  ): Promise<ChannelProfileResult | { status: "unsupported" }> => {
    const reader = readers[input.publisherKey]
    return reader ? reader(input) : Promise.resolve({ status: "unsupported" })
  },
})
