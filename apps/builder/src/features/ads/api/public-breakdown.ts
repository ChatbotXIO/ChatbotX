import { getAdsBreakdown } from "@chatbotx.io/business/ads-breakdown"
import {
  getBreakdownInputSchema,
  getBreakdownOutputSchema,
} from "@chatbotx.io/business/ads-breakdown/schema"
import { possibleErrorsOnListingResource } from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

export const GET_BREAKDOWN_DESCRIPTION =
  "How an ad account, one campaign, one ad set or one ad performed per audience group over a date range: `dimension` is `age`, `gender`, `country`, `placement` (platform and position) or `device`. Each row has spend (exact decimal text, in `currency`), impressions, reach, clicks, and conversations started, leads and purchases (null when the network sent none). Reach is the network's own estimate for THAT row; rows overlap, so reach is never added up (there is no total row). Read live from the network and cached for 10 minutes per ad account, object, range and dimension, so repeating a call is cheap; a workspace may ask 60 a minute. Meta (`adAccountId` `act_<id>` from `ads.listReportingAdAccounts`; `level` and `objectId` of the campaign, ad set or ad, omitted for the whole account) is read today. Google and TikTok answer `coverage.unavailable` with `networkNotSupported` and nothing is called. `coverage` says how the read went: `complete`, `partial` (more rows than one call reads), or `unavailable` with a `reason` (an empty `rows` is then NOT 'no audience'). Meta can omit reach on a range that starts more than 13 months ago. Needs the `ads` scope; a read-only token works."

export const adsBreakdownPublicRouter = {
  getBreakdown: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/breakdown",
      summary: "Get audience breakdown",
      description: GET_BREAKDOWN_DESCRIPTION,
      tags: ["Ads"],
    })
    .input(getBreakdownInputSchema)
    .output(getBreakdownOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      getAdsBreakdown({ ...input, workspaceId: context.workspace.id }),
    ),
}
