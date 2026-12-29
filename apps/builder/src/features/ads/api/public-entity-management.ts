import {
  deleteAdsEntity,
  dismissAdsAdvice,
  duplicateAdsEntity,
  getAdsEntityRecommendations,
  getSpendGuardRails,
  listAdsChanges,
  listDismissedAdvice,
  previewAdsBulkChange,
  previewAdsEntityChange,
  previewDeleteAdsEntity,
  restoreAdsAdvice,
  setSpendGuardRails,
  updateAdsBulkEntities,
  updateAdsEntity,
  updateAdsEntityStatus,
} from "@chatbotx.io/business/ads-entity-management"
import {
  dismissAdviceInputSchema,
  dismissAdviceOutputSchema,
  listDismissedAdviceInputSchema,
  listDismissedAdviceOutputSchema,
  restoreAdviceInputSchema,
  restoreAdviceOutputSchema,
} from "@chatbotx.io/business/ads-entity-management/dismissed-advice-schema"
import {
  bulkUpdateEntitiesInputSchema,
  bulkUpdateEntitiesOutputSchema,
  previewBulkChangeInputSchema,
  previewBulkChangeOutputSchema,
} from "@chatbotx.io/business/ads-entity-management/entity-bulk-schema"
import {
  previewChangeInputSchema,
  previewChangeOutputSchema,
  setSpendGuardRailsInputSchema,
  spendGuardRailsSchema,
  updateEntityInputSchema,
  updateEntityOutputSchema,
} from "@chatbotx.io/business/ads-entity-management/entity-change-schema"
import {
  deleteEntityInputSchema,
  deleteEntityOutputSchema,
  duplicateEntityInputSchema,
  duplicateEntityOutputSchema,
  previewDeleteInputSchema,
  previewDeleteOutputSchema,
} from "@chatbotx.io/business/ads-entity-management/entity-structure-schema"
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
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { tokenHasAnyScope } from "@/lib/public-api/token-scope"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  ADS_BULK_UPDATE_ENTITIES_PATH,
  ADS_DELETE_ENTITY_PATH,
  ADS_DUPLICATE_ENTITY_PATH,
  ADS_PREVIEW_BULK_CHANGE_PATH,
} from "../lib/api-paths"

// Owner decision (2026-12-24): turning ads on or off needs the `ads` scope,
// not `adsAdmin`; a read-only token is refused (not a GET). Turning on is
// confirmed only in the builder: this API does not ask again.
const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")
const adminTokenAuthAPI = workspaceTokenAuthAPIForScope("adsAdmin")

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
  "Our own history of changes made to ad objects through this product (the builder, the API, the CLI or an MCP client), newest first, one row per object and field. Today: `status` (`ads.updateEntityStatus`), `name`, `dailyBudget`, `lifetimeBudget`, `spendCap`, `startTime`, `endTime` and `bidAmount` (`ads.updateEntity`); times are UTC text such as `2026-12-30T03:00:00Z`, `none` is no end time or no spend cap. Each row has the object's `objectName` as our synced copy holds it now, and the actor's kind and id; the actor's `name` is returned only to a token with the `adsAdmin` scope (a workspace superAdmin in the builder), null for everyone else. It is read from our records, never from the network: a change made in the network's own tool is not here. Filter by `network`, `level`, `objectId`, `adAccountId`, `field` (`budget` covers daily and lifetime), `actorKind`, `actorId`, `state` and time; page with `nextCursor`. `state` says how it ended: `applied` (the read-back shows the target), `rejected` (nothing changed), `accepted` (the network applies it later, see `effectiveAt`), `unknown` (no proof either way; a read that still shows the old value is NOT a failure, because the change may land later: look at the object, never assume). `code` gives the reason. Rows are kept 25 months. Needs the `ads` scope; a read-only token works."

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
      listAdsChanges(
        { ...input, workspaceId: context.workspace.id },
        {
          caller: { via: "token", credentialId: replayScopeOf(context) },
          canSeeActors: tokenHasAnyScope(context.apiToken?.scopes, [
            "adsAdmin",
          ]),
        },
      ),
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

  updateEntity: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/ads/entities",
      summary: "Change ad name, budget, spend cap, schedule or bid",
      description:
        "Changes ONE Meta campaign, ad set or ad (other networks answer `notSupported`; Google and TikTok are not built): `change.kind` `rename` (`name`), `budget` (`amount`, in major units of the ad account's currency, as text: `12.50`; a currency without decimals such as VND or JPY takes whole numbers, more decimals are refused with `invalidAmount`, never rounded) or `spendCap` / `removeSpendCap` (campaigns only; removing a cap is its own kind). A budget is changed where Meta holds it: on the campaign when the campaign has the budget (campaign budget optimization), else on the ad set (a campaign whose ad sets hold the budget answers `budgetOnAdSets`, an ad set under a campaign budget `budgetOnCampaign`); it keeps its kind (daily or lifetime). `schedule` (`edge` `start` or `end`, `at` an ISO-8601 time with its offset; ad sets only, ONE edge per call, Meta then allows the next change of that ad set after 30 seconds) moves an ad set's start (only while it has not started: `alreadyStarted`; Meta's reference does not say what it does with a started ad set, so we refuse before sending) or its end (an end cannot be removed here); both must lie in the future (`scheduleInPast`) and the end after the start (`scheduleOrder`); times are stored and answered as UTC text. `bid` (`amount`, ad sets only) changes the bid cap or target cost of an ad set that already has one with the bid-cap or cost-cap strategy (else `bidNotApplicable`; the strategy is never switched); it overwrites the previous bid and is a spend warning above the warning ratio like a budget. A change other than a rename needs two things first: call `ads.previewChange` with the same `network`, `level`, `id` and `change`, and pass its `previewToken` (10 minutes, works once) and its `current` as `expected`; a rename needs neither. The object is read live right before sending: another value than `expected` is `stale`; a lifetime budget lowered below 110% of what it has spent is `belowSpendFloor` (Meta's rule, Ad Set reference); a budget above the workspace's enforced maximum for its currency is `aboveMaximum` (nobody can confirm past it; see `ads.getSpendGuardRails`); a budget above the warning ratio (2 times by default) of its value now or 24 hours ago, or removing a spend cap, is `confirmSpendRequired` unless `confirmSpend` is true: set it only after a person confirmed the warning shown by the preview. The result's `outcome` is `updated` (read back from Meta), `unchanged`, `rejected` (`code`) or `unverified` (the change may or may not have been made: look at the object before trying again). Meta's own limits apply: one change per object every 30 seconds (`tooSoon`), rate limits (`throttled`), and a spend cap of at least about USD 100 (Meta refuses less: `providerRejected`). A workspace may make 20 write calls a minute (previews count). Needs the `ads` scope and a full-access token. Send an `Idempotency-Key` header to make a retry safe: the same key with the same body answers with the stored result (a different body is 422 `idempotencyKeyReused`, a call still running 409 `idempotencyKeyConflict`). Each change is recorded in `ads.listChanges`.",
      tags: ["Ads"],
    })
    .input(
      updateEntityInputSchema.meta({
        examples: [
          {
            network: "meta",
            level: "adSet",
            id: "120212345678900001",
            change: { kind: "budget", amount: "50.00" },
            expected: "30.00",
            previewToken: "00000000-0000-4000-8000-000000000000",
          },
        ],
      }),
    )
    .output(updateEntityOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      updateAdsEntity(
        { ...input, workspaceId: context.workspace.id },
        { via: "token", credentialId: replayScopeOf(context) },
        {
          idempotencyKey:
            context.headers.get(IDEMPOTENCY_KEY_HEADER)?.trim() || null,
        },
      ),
    ),

  previewChange: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/entities/preview",
      summary: "Preview ad name, budget, spend cap, schedule or bid change",
      description:
        "What `ads.updateEntity` would do, without sending anything: reads the object live from Meta and returns `current` (pass it back as `expected`), `target`, the budget's `period` and the `currency`, the spend `warnings` (`overRatio`, `overRatioOfDayAgo`, `capRemoved`: a person must confirm them before `confirmSpend` is true), `minimumBudget` (a lowered lifetime budget's floor) and, when the change can be applied, a `previewToken` (10 minutes, one use, bound to this workspace, this caller and this exact input). When it would be refused, `refused` says why and no token is issued. The live read counts as a write call against the workspace's 20 a minute. Needs the `ads` scope and a full-access token.",
      tags: ["Ads"],
    })
    .input(previewChangeInputSchema)
    .output(previewChangeOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      previewAdsEntityChange(
        { ...input, workspaceId: context.workspace.id },
        { via: "token", credentialId: replayScopeOf(context) },
      ),
    ),

  previewBulkChange: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: ADS_PREVIEW_BULK_CHANGE_PATH,
      summary: "Preview bulk rename, budget or schedule change",
      description:
        "What `ads.bulkUpdateEntities` would do to up to 50 Meta campaigns, ad sets or ads (other networks answer `notSupported` per row; turning ads on or off in bulk is `ads.updateEntityStatus`), without sending anything. `operation.kind` is `rename` (`template`, where `{name}` stands for the name now: `Spring - {name}`), `findReplace` (`find`, `replace`; exact, case sensitive), `setBudget` (`amount`, major units of each account's currency, each budget keeps its own kind), `changeBudgetPercent` (`percent`, signed, -90 to 1000, at most two decimals, rounded half up to the currency's smallest unit) or `shiftSchedule` (`edge` `start` or `end`, `days`, `hours`, signed; ad sets only). Each object is read live and its explicit change is worked out from what it holds now, then judged by the rules of `ads.previewChange` (stale, below the spend floor, spend warnings, the enforced maximum, an ad set whose budget sits on its campaign, a start that has begun, a schedule in the past). `rows` has one entry per id with `current`, `target`, `warnings` and, when it would not be sent, `refused` (`invalidTarget` when the new name is empty or over 400 characters or there is nothing to compute from; `conflictingTargets` when another row of the call writes the same value). A row already at its target has `refused` null and is not in `applicable`. `applicable` holds the rows that can be applied, in the exact shape `ads.bulkUpdateEntities` takes as `rows`, and `previewToken` is valid 10 minutes, works once and is bound to this workspace, this caller and exactly those rows. Each row is judged alone here; when the rows are applied one after another the 24-hour spend ledger judges them together, so a later row can be refused `aboveMaximum` although its preview was fine. The whole call counts as one write call of the workspace's 20 a minute. Needs the `ads` scope and a full-access token.",
      tags: ["Ads"],
    })
    .input(
      previewBulkChangeInputSchema.meta({
        examples: [
          {
            network: "meta",
            level: "adSet",
            ids: ["120212345678900001", "120212345678900002"],
            operation: { kind: "changeBudgetPercent", percent: "-20" },
          },
        ],
      }),
    )
    .output(previewBulkChangeOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      previewAdsBulkChange(
        { ...input, workspaceId: context.workspace.id },
        { via: "token", credentialId: replayScopeOf(context) },
      ),
    ),

  bulkUpdateEntities: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: ADS_BULK_UPDATE_ENTITIES_PATH,
      summary: "Change several ad objects at once",
      description:
        "Applies up to 50 changes (the `applicable` rows of `ads.previewBulkChange`, unchanged) to Meta campaigns, ad sets or ads of one `level` (other networks answer `notSupported`). It needs the `previewToken` of that preview for exactly these `rows`, even for a rename; a token that is missing, used, expired or for other rows is `previewRequired` for every row and nothing is sent. Rows run one after another in the order given, each through the same steps as `ads.updateEntity`: the object is read live right before the send, another value than the row's `expected` is `stale`, the guard rails apply per row (`confirmSpendRequired` unless `confirmSpend` is true, which applies to every row that has a spend warning; `aboveMaximum` can never be confirmed), a budget raise is counted in the workspace's 24-hour spend ledger before it is sent so later rows meet the total of the earlier ones, and Meta's own limits apply (one change per object every 30 seconds: `tooSoon`; `throttled`). Rows never roll back: `results` has one entry per row, in order, each `updated`, `unchanged`, `rejected` (`code`) or `unverified` (the change may or may not have been made: look at the object before trying again; we never send twice). One row failing does not stop the others. Two rows that write the same value of the same object are refused `conflictingTargets` (with different changes none is sent, with equal ones only the first), so an object is changed once per call; an ad set whose budget sits on its campaign is `budgetOnCampaign`, so a shared campaign budget is edited once, through the campaign. A call that takes long is safe to retry with the same `Idempotency-Key`: the same key with the same body answers with the stored result (a different body is 422 `idempotencyKeyReused`, a call still running 409 `idempotencyKeyConflict`); if a call is lost before answering, a recovery job reads the objects back and never re-sends. A workspace may make 20 write calls a minute. Needs the `ads` scope and a full-access token. Each row is recorded in `ads.listChanges`.",
      tags: ["Ads"],
    })
    .input(
      bulkUpdateEntitiesInputSchema.meta({
        examples: [
          {
            network: "meta",
            level: "adSet",
            rows: [
              {
                id: "120212345678900001",
                change: { kind: "budget", amount: "40.00" },
                expected: "50.00",
              },
            ],
            previewToken: "00000000-0000-4000-8000-000000000000",
          },
        ],
      }),
    )
    .output(bulkUpdateEntitiesOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      updateAdsBulkEntities(
        { ...input, workspaceId: context.workspace.id },
        { via: "token", credentialId: replayScopeOf(context) },
        {
          idempotencyKey:
            context.headers.get(IDEMPOTENCY_KEY_HEADER)?.trim() || null,
        },
      ),
    ),

  getSpendGuardRails: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/spend-guard-rails",
      summary: "Get spend guard rails",
      description:
        "The workspace's spend guard rails: `warningRatio` (a budget raise above this many times the budget now, or the budget 24 hours ago, needs a confirmation; 2 by default) and `maximums`, per currency code the largest DAILY budget anyone may set (none by default; a lifetime budget is compared per remaining day). They apply to budget changes on existing campaigns and ad sets (`ads.previewChange` / `ads.updateEntity`, the Campaigns tab) and to turning ads on (`ads.updateEntityStatus`, `ads.publishCampaign`): the budgets switched on are added up with everything turned on or reserved through this product in the last 24 hours (a budget shared by several campaigns counts once) and the total may not pass a maximum; far above the account's usual daily spend needs a confirmation (`confirmSpend`). Creating an ad is paused and is not limited; its budget is judged when it is turned on. Change them with `ads.setSpendGuardRails`.",
      tags: ["Ads"],
    })
    .output(spendGuardRailsSchema)
    .errors(possibleErrorsOnFindingResource)
    .handler(({ context }) => getSpendGuardRails(context.workspace.id)),

  setSpendGuardRails: adminTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/ads/spend-guard-rails",
      summary: "Set spend guard rails",
      description:
        "Sets the warning ratio (`null` returns to 2) and the per-currency enforced maximum daily budgets (a currency set to a decimal text replaces its maximum, `null` removes it, a currency left out keeps its own). Nobody can confirm past a maximum when changing a budget with `ads.updateEntity` or turning ads on. Needs the `adsAdmin` scope and a full-access token; in the builder it is a workspace superAdmin.",
      tags: ["Ads"],
    })
    .input(setSpendGuardRailsInputSchema)
    .output(spendGuardRailsSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      setSpendGuardRails(context.workspace.id, input),
    ),

  previewDeleteEntity: adminTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/entities/delete-preview",
      summary: "Preview deleting campaign, ad set or ad",
      description:
        "What `ads.deleteEntity` would delete, without sending anything: reads the Meta object live (other networks answer `notSupported`) and returns its `name` (what a person types to confirm), `childCounts` (the ad sets and ads our synced copy holds under it: Meta deletes them with a campaign or an ad set), and a `previewToken` (10 minutes, one use, bound to this workspace, this caller and this exact object). A delete without a valid token is refused with `previewRequired` and nothing is sent. The live read counts as a write call against the workspace's 20 a minute. It is a GET so it also works on a workspace whose plan has expired. Needs a full-access token with the `adsAdmin` scope (in the builder: a workspace superAdmin).",
      tags: ["Ads"],
    })
    .input(previewDeleteInputSchema)
    .output(previewDeleteOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context, input }) =>
      previewDeleteAdsEntity(
        { ...input, workspaceId: context.workspace.id },
        { via: "token", credentialId: replayScopeOf(context) },
      ),
    ),

  deleteEntity: adminTokenAuthAPI
    .route({
      method: "DELETE",
      // Its own path (the object's id; `network` and `level` are in the body, which an id alone cannot say), apart from `ads.updateEntity`: the outer idempotency cache is switched off for it by path.
      path: ADS_DELETE_ENTITY_PATH,
      summary: "Delete campaign, ad set or ad",
      description:
        "Deletes ONE Meta campaign, ad set or ad for good (`DELETE /<id>`: Meta has no restore, and deleting a campaign or an ad set deletes the ad sets and ads under it; other networks answer `notSupported`). Call `ads.previewDeleteEntity` first and pass its `previewToken` (10 minutes, works once, only for that object): a missing, used, expired or another object's token is `previewRequired` and nothing is sent. The object must belong to an ad account the workspace's own connections reach. `outcome` is `deleted` (Meta confirmed it), `rejected` (`code`: nothing was deleted) or `unverified` (the delete may or may not have happened: look at the object in Ads Manager before trying again; we never send a delete twice). Meta allows one change per object every 30 seconds (`tooSoon`). A workspace may make 20 write calls a minute. Still allowed on a workspace whose plan has expired. Needs a full-access token with the `adsAdmin` scope (in the builder: a workspace superAdmin). Send an `Idempotency-Key` header to make a retry safe: the same key with the same body answers with the stored result (a different body is 422 `idempotencyKeyReused`, a call still running 409 `idempotencyKeyConflict`). Each delete is recorded in `ads.listChanges` as the field `delete`.",
      tags: ["Ads"],
    })
    .input(
      deleteEntityInputSchema.meta({
        examples: [
          {
            network: "meta",
            level: "adSet",
            id: "120212345678900001",
            previewToken: "00000000-0000-4000-8000-000000000000",
          },
        ],
      }),
    )
    .output(deleteEntityOutputSchema)
    .errors(possibleErrorsOnDeletingResource)
    .handler(({ context, input }) =>
      deleteAdsEntity(
        { ...input, workspaceId: context.workspace.id },
        { via: "token", credentialId: replayScopeOf(context) },
        {
          idempotencyKey:
            context.headers.get(IDEMPOTENCY_KEY_HEADER)?.trim() || null,
        },
      ),
    ),

  duplicateEntity: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: ADS_DUPLICATE_ENTITY_PATH,
      summary: "Duplicate campaign, ad set or ad",
      description:
        "Copies ONE Meta campaign, ad set or ad (`POST /<id>/copies`; other networks answer `notSupported`; Google has no copy call). The copy is ALWAYS created PAUSED (it never starts spending; turning it on is `ads.updateEntityStatus`) and its own name gets the suffix ` - Copy`. `deepCopy` also copies the children of a campaign or an ad set, only while it has at most 3 ads in all (Meta's limit for a synchronous copy: more is `deepCopyTooLarge` and nothing is sent). The copy is a create-type call: it is sent once and NEVER retried. `outcome` is `created` (`copyId`), `rejected` (`code`) or `unverified` (a copy may or may not have been made: check Ads Manager for a copy before trying again). Meta allows one change per object every 30 seconds (`tooSoon`). A workspace may make 20 write calls a minute. Needs the `ads` scope and a full-access token. Send an `Idempotency-Key` header to make a retry safe: the same key with the same body answers with the stored result instead of copying again (a different body is 422 `idempotencyKeyReused`, a call still running 409 `idempotencyKeyConflict`). Each copy is recorded in `ads.listChanges` as the field `duplicate`.",
      tags: ["Ads"],
    })
    .input(
      duplicateEntityInputSchema.meta({
        examples: [
          {
            network: "meta",
            level: "adSet",
            id: "120212345678900001",
            deepCopy: true,
          },
        ],
      }),
    )
    .output(duplicateEntityOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      duplicateAdsEntity(
        { ...input, workspaceId: context.workspace.id },
        { via: "token", credentialId: replayScopeOf(context) },
        {
          idempotencyKey:
            context.headers.get(IDEMPOTENCY_KEY_HEADER)?.trim() || null,
        },
      ),
    ),

  dismissAdvice: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/advice/dismiss",
      summary: "Hide ad network advice",
      description:
        "Hides one piece of the network's advice (`ads.getEntityRecommendations`, by its `type`) for one object. Our own hide: nothing is sent to the network, and the advice still shows in the network's own tool. Hiding it again changes nothing. Undo it with `ads.restoreAdvice`; `ads.listDismissedAdvice` lists what is hidden. Needs the `ads` scope and a full-access token.",
      tags: ["Ads"],
    })
    .input(dismissAdviceInputSchema)
    .output(dismissAdviceOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      dismissAdsAdvice(
        { ...input, workspaceId: context.workspace.id },
        { userId: null },
      ),
    ),

  restoreAdvice: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/advice/restore",
      summary: "Show hidden ad network advice again",
      description:
        "Undoes `ads.dismissAdvice` for one object and advice `type`. Restoring advice that is not hidden changes nothing. Nothing is sent to the network. Needs the `ads` scope and a full-access token.",
      tags: ["Ads"],
    })
    .input(restoreAdviceInputSchema)
    .output(restoreAdviceOutputSchema)
    .errors(possibleErrorsOnMutatingResource)
    .handler(({ context, input }) =>
      restoreAdsAdvice({ ...input, workspaceId: context.workspace.id }),
    ),

  listDismissedAdvice: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/advice/dismissed",
      summary: "List hidden ad network advice",
      description:
        "Every piece of network advice the workspace hid with `ads.dismissAdvice`: the object (`network`, `level`, `id`), the advice `adviceKey` (its `type`) and when it was hidden. Read from our own records; no call to the network. Needs the `ads` scope; a read-only token works.",
      tags: ["Ads"],
    })
    .input(listDismissedAdviceInputSchema)
    .output(listDismissedAdviceOutputSchema)
    .errors(possibleErrorsOnListingResource)
    .handler(({ context }) => listDismissedAdvice(context.workspace.id)),
}
