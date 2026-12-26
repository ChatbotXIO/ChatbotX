import { adsAttentionService } from "@chatbotx.io/business/ads-attention"
import {
  adAccountCheckSchema,
  checkAdAccountInputSchema,
  listAttentionInputSchema,
  listAttentionOutputSchema,
} from "@chatbotx.io/business/ads-attention/schema"
import { resolveForceRefresh } from "@/lib/public-api/force-refresh"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  checkAdAccountErrors,
  listAttentionErrors,
} from "../lib/attention-error-sets"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

const ATTENTION_ITEM_EXAMPLE = {
  id: "7012345678901234",
  kind: "rejected",
  network: "meta",
  adAccountId: "act_1234567890",
  adAccountName: "Shop main account",
  subject: {
    level: "ad",
    key: "120210000000000001",
    name: "Summer sale - video",
  },
  reasonCode: "DISAPPROVED",
  openedAt: "2026-12-26T08:15:00.000Z",
  episodeId: "7012345678901235",
  fixUrl: null,
} as const

const AD_ACCOUNT_CHECK_EXAMPLE = {
  network: "meta",
  adAccountId: "act_1234567890",
  ready: false,
  checkedBy: "liveRead",
  accountStatus: "1",
  connection: { channel: "messenger", integrationId: "123456" },
  blockers: [{ reason: "noPaymentMethod", fixUrl: null }],
} as const

/** `ads.listAttention`, `ads.checkAdAccount`: the builder's twins are in `attention.ts`. */
export const adsAttentionPublicRouter = {
  listAttention: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/attention",
      summary: "List ads that need attention",
      description:
        "What needs fixing on the workspace's ad accounts now, newest first, cursor-paginated: `accountUnavailable` (the account cannot serve ads), `billingWarning` (a billing state such as unsettled, pending settlement or grace period, or ads waiting for billing info), `paymentBlocker` (a payment method confirmed missing by a live read of a Meta account, e.g. `ads.checkAdAccount`; an unknown one never opens it), `rejected` (an ad disapproved), `deliveryIssue` (an object with issues, e.g. Meta `WITH_ISSUES`, Google `NOT_ELIGIBLE`), `reconnect` (the connection must be reconnected) and `syncFailing` (our sync of the account is failing or stalled). Items come from our synced copy, our sync's own health and the stored state of the connections (`reconnect` also opens when every connection behind an account is invalid or expired), not a live read (except `paymentBlocker`): they open and resolve as each account syncs (`ads.getSyncHealth` shows when). An account-level `accountUnavailable` or `reconnect` hides the items of its campaigns, ad sets and ads until it is resolved; accounts left out of the workspace's choice or deleted show nothing, and an account whose access is lost shows only `reconnect`. Filter by `network`, `adAccountId` or `kind`. Each item keeps its `id` while open; `episodeId` changes when it opens again after being resolved. No network call is made.",
      tags: ["Ads"],
    })
    .input(
      listAttentionInputSchema.meta({
        examples: [{ network: "meta", kind: "rejected", limit: 50 }],
      }),
    )
    .output(
      listAttentionOutputSchema.meta({
        examples: [{ data: [ATTENTION_ITEM_EXAMPLE], nextCursor: null }],
      }),
    )
    .errors(listAttentionErrors)
    .handler(({ context, input }) =>
      adsAttentionService.list({ ...input, workspaceId: context.workspace.id }),
    ),

  checkAdAccount: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/ad-accounts/check",
      summary: "Check ad account",
      description:
        "Whether a new ad can run on the ad account now, and if not why (`blockers`), before you create one. Meta: the account is read through a channel connection (the one you pass with `channel` and `integrationId`, else the first that lists the account; cached up to 5 minutes, `refresh` reads now) and the answer is the one ad creation uses: `disabled`, `unsettled`, `inReview`, `closed`, `unavailable` from the account status, `noAdvertiseAccess` when the connected user may only view reports, `noPaymentMethod` when the account has no payment method (only said when the user may advertise; unknown payment never blocks). Google and TikTok: the account as our last sync saw it: `accessLost` (reconnect) or `unavailable` (Google `SUSPENDED`, `CANCELED`, `CLOSED`); we read no payment or permission signal for them, so an account that is not blocked is `ready: null` (unknown), not `true`. TikTok statuses are not judged yet.",
      tags: ["Ads"],
    })
    .input(
      checkAdAccountInputSchema.meta({
        examples: [{ network: "meta", adAccountId: "act_1234567890" }],
      }),
    )
    .output(adAccountCheckSchema.meta({ examples: [AD_ACCOUNT_CHECK_EXAMPLE] }))
    .errors(checkAdAccountErrors)
    .handler(({ context, input: { refresh, ...input } }) =>
      adsAttentionService.checkAdAccount({
        ...input,
        workspaceId: context.workspace.id,
        forceRefresh: resolveForceRefresh(context, refresh) === true,
      }),
    ),
}
