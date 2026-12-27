import { listAdsNetworkChanges } from "@chatbotx.io/business/ads-network-history"
import {
  listNetworkChangesInputSchema,
  listNetworkChangesOutputSchema,
} from "@chatbotx.io/business/ads-network-history/schema"
import { possibleErrorsOnListingResource } from "@/lib/orpc/orpc-error-helper"
import { tokenHasAnyScope } from "@/lib/public-api/token-scope"
import { workspaceTokenAuthAPIForScope } from "@/orpc"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

export const LIST_NETWORK_CHANGES_DESCRIPTION =
  "What the ad network itself reports as changed in an ad account (who, when, what kind, on which object), newest first, for a window of 7 days at most on Meta and 30 days on Google (Google also keeps nothing older than 30 days; default: the last 7 days). Read live from the network on every call; nothing is stored, so it costs the network's quota: a workspace may make 30 reads a minute on Meta and 6 on Google. Our own record of what this product changed is `ads.listChanges`: this list also contains our changes, because the network reports every change whoever made it. Each event is `origin: unknown`; `possibleRelatedChangeIds` names our own changes to the same object, of the same kind, made within minutes, as a HINT only (both records stay). `kinds` are our words for the change; an event we have no label for is `other` (the network's own name is in `vendorType`, for support). Google Ads Editor changes are not reported, a Google change can show up 3 minutes late, and Meta's retention beyond a week is not documented. Meta needs `adAccountId` (`act_<id>` from `ads.listReportingAdAccounts`); Google reads the workspace's one connected account. TikTok is not supported (its change log is a downloaded file whose format is not verified). `coverage` says how the read went: `complete`, `partial` (a second held more changes than one call can read), or `unavailable` with a `reason` (nothing is guessed, an empty `events` is then NOT 'no changes'). Page with `nextCursor` and the same filters: the window is frozen in the cursor. Names and emails (`actor`) are removed unless the token has the `adsAdmin` scope (`peopleHidden`). Needs the `ads` scope; a read-only token works."

export const adsNetworkHistoryPublicRouter = {
  listNetworkChanges: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/network-changes",
      summary: "List ad network changes",
      description: LIST_NETWORK_CHANGES_DESCRIPTION,
      tags: ["Ads"],
    })
    .input(listNetworkChangesInputSchema)
    .output(listNetworkChangesOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      listAdsNetworkChanges(
        { ...input, workspaceId: context.workspace.id },
        {
          canSeePeople: tokenHasAnyScope(context.apiToken?.scopes, [
            "adsAdmin",
          ]),
        },
      ),
    ),
}
