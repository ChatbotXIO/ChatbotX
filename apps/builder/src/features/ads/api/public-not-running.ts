import { adsNotRunningService } from "@chatbotx.io/business/ads-not-running"
import {
  explainNotRunningInputSchema,
  explainNotRunningOutputSchema,
} from "@chatbotx.io/business/ads-not-running/schema"
import { possibleErrorsOnFindingResource } from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

export const EXPLAIN_NOT_RUNNING_DESCRIPTION =
  "Explains why one campaign, ad set (`level: adSet`) or ad is not running, from our own copy of the ad inventory: no network call. The answer lists the reasons we can name from what the last sync stored, most important first: the object is deleted or archived, its own switch is off or one above it is, review (rejected, in review, partly approved, other issues), the ad account (disabled, closed, access lost, balance used up), the schedule (not started, ended), a budget that is used up, then notes (Google learning phase, a budget that limits delivery) and the state of our copy (`syncStale`). Each reason says which object it is about (`source`). Only what the network's own documentation says is turned into a reason: a budget used up is known for TikTok only, the learning phase for Google only; for the rest there is no reason rather than a guess. `verdict: noReasonFound` means nothing stored stops the object (it may be delivering); it does not prove it is. Every reason is as of `lastSyncedAt`. Use `ads.listCampaignTree` for the ids. Needs the `ads` scope; a read-only token works."

/** `ads.explainNotRunning`: the builder's twin is in `not-running.ts`. */
export const adsNotRunningPublicRouter = {
  explainNotRunning: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/campaign-tree/explain",
      summary: "Explain why ads do not run",
      description: EXPLAIN_NOT_RUNNING_DESCRIPTION,
      tags: ["Ads"],
    })
    .input(
      explainNotRunningInputSchema.meta({
        examples: [{ level: "campaign", id: "1234567890" }],
      }),
    )
    .output(explainNotRunningOutputSchema)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context, input }) =>
      adsNotRunningService.explain({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),
}
