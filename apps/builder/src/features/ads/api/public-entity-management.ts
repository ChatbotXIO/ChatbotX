import {
  getAdsEntityRecommendations,
  listAdsChanges,
  updateAdsEntityStatus,
} from "@chatbotx.io/business/ads-entity-management"
import {
  getEntityRecommendationsInputSchema,
  getEntityRecommendationsOutputSchema,
  listChangesInputSchema,
  listChangesOutputSchema,
  updateEntityStatusInputSchema,
  updateEntityStatusOutputSchema,
} from "@chatbotx.io/business/ads-entity-management/schema"
import { IDEMPOTENCY_KEY_HEADER } from "@/lib/idempotency/constants"
import {
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"

// Owner decision (2026-12-24): turning ads on or off needs the `ads` scope,
// not `adsAdmin`; a read-only token is refused (not a GET). Turning on is
// confirmed only in the builder: this API does not ask again.
const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

const statusExample = {
  network: "meta",
  level: "ad",
  ids: ["120212345678901234", "120212345678901235"],
  status: "paused",
} as const

const recommendationsExample = {
  network: "meta",
  level: "adSet",
  ids: ["120212345678900001"],
} as const

export const LIST_CHANGES_DESCRIPTION =
  "Our own history of changes made to ad objects through this product (the builder, the API, the CLI or an MCP client), newest first, one row per object and field. Today: `status` (`ads.updateEntityStatus`). It is read from our records, never from the network: a change made in the network's own tool is not here. Filter by `network`, `level`, `objectId`, `adAccountId`, `state` and time; page with `nextCursor`. `state` says how it ended: `applied` (the read-back shows the target), `rejected` (nothing changed), `accepted` (the network applies it later, see `effectiveAt`), `unknown` (no proof either way; a read that still shows the old value is NOT a failure, because the change may land later: look at the object, never assume). `code` gives the reason. Rows are kept 25 months. Needs the `ads` scope; a read-only token works."

/**
 * Who a retry belongs to: the credential, and for an MCP client (one OAuth
 * client serves many people) the person it acts for, so two people never share
 * a key.
 */
const replayScopeOf = (context: {
  apiCredentialId?: string
  oauthPrincipal?: { subject: string }
}): string =>
  context.oauthPrincipal
    ? `${context.apiCredentialId ?? "oauth"}:${context.oauthPrincipal.subject}`
    : (context.apiCredentialId ?? "token")

/** `ads.updateEntityStatus` and `ads.getEntityRecommendations`: the builder's twins are in `entity-management.ts`. */
export const adsEntityManagementPublicRouter = {
  updateEntityStatus: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/ads/entities/status",
      summary: "Turn ads on or off",
      description:
        "Sets the own switch of up to 50 campaigns, ad sets or ads of one network (`active` or `paused`). Meta, Google and TikTok today; any other network answers `notSupported` per id (`networkCapabilities[].operations` of `ads.getAttributedAds` says which network can). Each id must be an object of an ad account the workspace's own connections reach, at `level`; any other id is refused without calling the network. Nothing is retried: each row says `updated` (read back from the network), `unchanged`, `rejected` with a `code`, or `unverified` (the change may or may not have been made: read the report before trying again). Meta accepts one change per object every 30 seconds: a row refused with `tooSoon` says how long to wait (`retryAfterSeconds`). Google (status `ENABLED` / `PAUSED`; an ad set is an ad group, an ad id is `adGroupId~adId`) changes the batch in one request, each object counted as one operation of the platform's daily Google Ads budget: past it every id is `throttled` with `retryAfterSeconds` and nothing is sent (conversion uploads are never stopped by it); `tooSoon` there means another change of the object is in flight. TikTok (status `ENABLE` / `DISABLE`; an ad set is an ad group; ids are TikTok's decimal ids, an ad is its `ad_id_v2` and an Upgraded Smart+ ad its `smart_plus_ad_id`) is sent 20 ids at a time, each request counted against TikTok's per-endpoint limits (past them `throttled` with `retryAfterSeconds`); a legacy Smart+ object is `notSupported`, `tooSoon` means another change of the object is in flight, and `effectiveStatus` is null. Google's and TikTok's parts follow their documentation and were not yet checked on a real account. A workspace may make 20 calls a minute; a call past that changes nothing and refuses every id with `throttled` and `retryAfterSeconds`. `active` may start spending: ask the person before turning anything on. Turning a campaign off does not change the switches of its ad sets and ads; on Meta their delivery then reads `CAMPAIGN_PAUSED` (Google's and TikTok's delivery status is not read: `effectiveStatus` is null). The report shows the new status on the next read. Needs the `ads` scope and a full-access token. Send an `Idempotency-Key` header to make a retry safe: the same key with the same body answers with the stored result instead of changing anything again (a different body is 422 `idempotencyKeyReused`, a call still running 409 `idempotencyKeyConflict`; keys are remembered 25 months). Each change is recorded in `ads.listChanges`.",
      tags: ["Ads"],
    })
    .input(updateEntityStatusInputSchema.meta({ examples: [statusExample] }))
    .output(
      updateEntityStatusOutputSchema.meta({
        examples: [
          {
            results: [
              {
                id: "120212345678901234",
                outcome: "updated",
                adAccountId: "act_1234567890",
                configuredStatus: "PAUSED",
                effectiveStatus: "PAUSED",
                retryAfterSeconds: 30,
              },
              {
                id: "120212345678901235",
                outcome: "rejected",
                adAccountId: null,
                configuredStatus: null,
                effectiveStatus: null,
                code: "notFound",
              },
            ],
          },
        ],
      }),
    )
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      updateAdsEntityStatus(
        { ...input, workspaceId: context.workspace.id },
        { via: "token", credentialId: replayScopeOf(context) },
        {
          idempotencyKey:
            context.headers.get(IDEMPOTENCY_KEY_HEADER)?.trim() || null,
        },
      ),
    ),

  listChanges: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/changes",
      summary: "List ad changes",
      description: LIST_CHANGES_DESCRIPTION,
      tags: ["Ads"],
    })
    .input(listChangesInputSchema)
    .output(listChangesOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      listAdsChanges({ ...input, workspaceId: context.workspace.id }),
    ),

  getEntityRecommendations: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/entities/recommendations",
      summary: "Get ad network advice for ads",
      description:
        "The network's own advice (\"Cần cải thiện\") for up to 50 campaigns, ad sets or ads of one network: Meta's `/act_<id>/recommendations`, only the items that name the object, each with its text, the expected gain as Meta words it and a link into Ads Manager (https on www., business. or adsmanager.facebook.com, else null). Never our own opinion; an object without advice has an empty list. Applying advice is not offered. Google: its `recommendation` resource (not dismissed) for a campaign or an ad group, each with its type (Google sends no text) and a link to the optimization score page of the campaign on ads.google.com (else null); an ad is `notSupported`, as Google's advice never names one. TikTok: its ad group diagnosis (`/tool/diagnosis/get/`) for an ad group, each item with its type (`<category>:<issue>`, e.g. `bid_and_budget:SUGGEST_BUDGET`; TikTok sends no text and the docs name no Ads Manager address, so `body` and `url` are null); a campaign, an ad and an Upgraded Smart+ ad group are `notSupported`; docs only, not checked on a real account. Ids are checked like `ads.updateEntityStatus`. Meta, Google and TikTok today. Read only.",
      tags: ["Ads"],
    })
    .input(
      getEntityRecommendationsInputSchema.meta({
        examples: [recommendationsExample],
      }),
    )
    .output(getEntityRecommendationsOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      getAdsEntityRecommendations({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),
}
