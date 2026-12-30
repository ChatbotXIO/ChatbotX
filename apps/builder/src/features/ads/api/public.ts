import {
  adsAnalyticsService,
  adsConversionService,
  adsRetargetService,
  batchCreate,
  contactReferralEventService,
  conversionRuleStatSchema,
  getCachedCustomAudiences,
  getCapiDeliverySummary,
  getCtwaFunnel,
  getCtwaFunnelTimeseries,
  listAllChannelExportRows,
  listExportRows,
  listRuleStats,
  type RuleEditor,
  resolveChannelAdAccountSources,
  suggestRulesForDestination,
  testAdsConversionRule,
  withRuleDestinations,
} from "@chatbotx.io/business"
import { z } from "zod"
import { adsCampaignPublicRouter } from "@/features/ads-campaign/api/public"
import { assertConversionEventsSendNotRateLimited } from "@/features/conversions/lib/rate-limit"
import { throwCapiTestEventRefusal } from "@/features/meta-conversions/lib/capi-operations"
import { possibleErrorsOnTestingConversionsDestination } from "@/features/meta-conversions/lib/error-sets"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnAdsExport,
  possibleErrorsOnAdsRange,
  possibleErrorsOnCreatingResource,
  possibleErrorsOnDeletingResource,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnReporting,
} from "@/lib/orpc/orpc-error-helper"
import { paginateInMemory } from "@/lib/public-api/list"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  possibleErrorsOnCreatingConversionRule,
  possibleErrorsOnEditingConversionRule,
  possibleErrorsOnSuggestingConversionRules,
  possibleErrorsOnTogglingConversionRule,
} from "../lib/error-sets"
import {
  adsAnalyticsOverviewPublicResponse,
  adsAnalyticsPublicRequest,
  adsAnalyticsTimeseriesPublicResponse,
  adsConversionEventIdParams,
  adsConversionEventPublicResource,
  adsConversionRuleIdParams,
  adsConversionRuleListResource,
  adsConversionRuleWithWarningsResource,
  batchCreateAdsConversionRulesPublicRequest,
  batchCreateAdsConversionRulesPublicResponse,
  capiDeliverySummaryPublicResponse,
  createAdsConversionRulePublicRequest,
  ctwaFunnelPublicResponse,
  ctwaFunnelTimeseriesPublicResponse,
  getCtwaFunnelPublicRequest,
  listAdsConversionExportRowsPublicRequest,
  listAdsConversionExportRowsPublicResponse,
  listAdsConversionRulesPublicRequest,
  listChannelAdAccountsPublicRequest,
  listChannelAdAccountsPublicRequestParams,
  listChannelAdAccountsPublicResponse,
  listCustomAudiencesPublicRequest,
  listCustomAudiencesPublicResponse,
  listReferralAdsPublicRequest,
  listReferralAdsPublicResponse,
  startRetargetAudienceSyncPublicRequest,
  startRetargetAudienceSyncPublicResponse,
  suggestAdsConversionRulesPublicRequest,
  suggestAdsConversionRulesPublicResponse,
  testAdsConversionRulePublicRequest,
  testAdsConversionRulePublicResponse,
  toggleAdsConversionRulePublicRequest,
  updateAdsConversionRulePublicRequest,
} from "../schema/public"
import {
  referralStatsRequest,
  referralStatsResponse,
} from "../schema/referral-stats"
import { adsAttentionPublicRouter } from "./public-attention"
import { adsBreakdownPublicRouter } from "./public-breakdown"
import { adsCampaignTreePublicRouter } from "./public-campaign-tree"
import { adsCreateRequestsPublicRouter } from "./public-create-requests"
import { adsEntityManagementPublicRouter } from "./public-entity-management"
import { adsExportPublicRouter } from "./public-export"
import { adsLeadFormsPublicRouter } from "./public-lead-forms"
import { adsLeadSignalsPublicRouter } from "./public-lead-signals"
import { adsLeadsPublicRouter } from "./public-leads"
import { adsNetworkHistoryPublicRouter } from "./public-network-history"
import { adsNotRunningPublicRouter } from "./public-not-running"
import { adsReportingPublicRouter } from "./public-reporting"
import { adsSavedViewsPublicRouter } from "./public-saved-views"
import { adsStagedChangesPublicRouter } from "./public-staged-changes"
import { adsSyncPublicRouter } from "./public-sync"
import { adsTrackingLinksPublicRouter } from "./public-tracking-links"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")
/** Routes that return unmasked contact data (names, phones, emails) also need the `contacts` scope. */
const contactDataTokenAuthAPI = workspaceTokenAuthAPIForScope("ads", [
  "contacts",
])

/** These routes are workspace-token only (none is in the mobile member allowlist), so every edit is made by the API token. */
const API_RULE_EDITOR: RuleEditor = { kind: "api" }

const adsConversionRulesPublicRouter = {
  listRules: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/conversion-rules",
      summary: "List Ads conversion rules",
      description:
        "Use this to find conversion rule ids before inspecting one with `ads.getRule` or changing one with `ads.updateRule`. Returns rules configured in this workspace.",
      tags: ["Ads"],
    })
    .input(listAdsConversionRulesPublicRequest)
    .output(
      z.object({
        data: z.array(adsConversionRuleListResource),
        pageCount: z.number().int(),
      }),
    )
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input: { page, perPage, ...input } }) => {
      const rules = await adsConversionService.list({
        ...input,
        workspaceId: context.workspace.id,
      })
      const paged = paginateInMemory(rules, { page, perPage })
      return {
        ...paged,
        data: await withRuleDestinations(context.workspace.id, paged.data),
      }
    }),

  getRule: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/conversion-rules/{id}",
      summary: "Get Ads conversion rule",
      description:
        "Returns one conversion rule's configuration and `duplicateWarnings`: other rules or trigger actions that already report the same event. Use `ads.listRules` to find its id first. Pass the returned `updatedAt` as `expectedUpdatedAt` when you change the rule, so a rule someone else changed in the meantime is refused instead of overwritten.",
      tags: ["Ads"],
    })
    .input(adsConversionRuleIdParams)
    .output(adsConversionRuleWithWarningsResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) =>
      adsConversionService.withDuplicateWarnings(
        await adsConversionService.findOrFail({
          id: input.id,
          workspaceId: context.workspace.id,
        }),
      ),
    ),

  createRule: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/conversion-rules",
      summary: "Create Ads conversion rule",
      description:
        "Adds a rule mapping a channel event to a conversion. Name where it reports with `destinationKey` (from `conversionDestinations.list`) or with `channel` and that channel's integration id. The trigger can be a tag, a template, a keyword, a reply, an order status (`orderStatus`, optionally only for orders from some `sources`) or contact info becoming known (`contactInfoProvided`); a Purchase or an order-value event can send a fixed value or the order total (`valueSource`). `audience` says who it sends for (`adAttributed`, the default, or `everyone`). The reply carries `duplicateWarnings`; use `ads.listRules` first to avoid duplicating an existing rule, or `ads.batchCreateRules` to create one rule on several destinations. Refused on a workspace whose plan has expired.",
      successStatus: 201,
      tags: ["Ads"],
    })
    .input(createAdsConversionRulePublicRequest)
    .output(adsConversionRuleWithWarningsResource)
    .errors(possibleErrorsOnCreatingConversionRule)
    .handler(
      async ({ context, input }) =>
        await adsConversionService.createFromRequest({
          workspaceId: context.workspace.id,
          editor: API_RULE_EDITOR,
          request: input,
        }),
    ),

  updateRule: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/ads/conversion-rules/{id}",
      summary: "Update Ads conversion rule",
      description:
        "Changes an existing conversion rule's configuration. Fields omitted from the body are left unchanged. This is also how a rule is enabled or disabled: pass `enabled` on its own to toggle status without touching other fields. Call `ads.getRule` to inspect current values first, and pass its `updatedAt` as `expectedUpdatedAt`: a rule changed by someone else since is refused with `ruleVersionConflict` (409). Move the rule to another destination with `destinationKey`. The reply carries `duplicateWarnings`. Refused on a workspace whose plan has expired.",
      tags: ["Ads"],
    })
    .input(adsConversionRuleIdParams.and(updateAdsConversionRulePublicRequest))
    .output(adsConversionRuleWithWarningsResource)
    .errors(possibleErrorsOnEditingConversionRule)
    .handler(({ context, input }) =>
      adsConversionService.updateFromRequest({
        workspaceId: context.workspace.id,
        editor: API_RULE_EDITOR,
        request: input,
      }),
    ),

  // Deprecated — use `ads.updateRule` instead. Kept for backward
  // compatibility with the pre-consolidation `PUT` method on this path;
  // hidden from MCP/CLI tool listings.
  updateRuleLegacy: workspaceTokenAuthAPI
    .route({
      method: "PUT",
      path: "/v1/ads/conversion-rules/{id}",
      summary: "Update Ads conversion rule",
      description:
        "Deprecated — this route used PUT to replace the whole rule; use `ads.updateRule` (PATCH) instead, which leaves omitted fields unchanged.",
      tags: ["Ads"],
      deprecated: true,
    })
    .input(adsConversionRuleIdParams.and(updateAdsConversionRulePublicRequest))
    .output(adsConversionRuleWithWarningsResource)
    .errors(possibleErrorsOnEditingConversionRule)
    .handler(({ context, input }) =>
      adsConversionService.updateFromRequest({
        workspaceId: context.workspace.id,
        editor: API_RULE_EDITOR,
        request: input,
      }),
    ),

  // Deprecated — use `ads.updateRule` with just `enabled` instead. Kept for
  // backward compatibility with the pre-consolidation `/status` path;
  // hidden from MCP/CLI tool listings.
  toggleRuleStatus: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/ads/conversion-rules/{id}/status",
      summary: "Enable or disable Ads conversion rule",
      description:
        "Deprecated — toggling status is now just `ads.updateRule` with only `enabled` in the body; this dedicated `/status` route no longer exists on the canonical surface.",
      deprecated: true,
      tags: ["Ads"],
    })
    .input(adsConversionRuleIdParams.and(toggleAdsConversionRulePublicRequest))
    .output(adsConversionRuleWithWarningsResource)
    .errors(possibleErrorsOnTogglingConversionRule)
    .handler(async ({ context, input }) =>
      adsConversionService.withDuplicateWarnings(
        await adsConversionService.toggleEnabled(
          { ...input, workspaceId: context.workspace.id },
          undefined,
          API_RULE_EDITOR,
        ),
      ),
    ),

  deleteRule: workspaceTokenAuthAPI
    .route({
      method: "DELETE",
      path: "/v1/ads/conversion-rules/{id}",
      summary: "Delete Ads conversion rule",
      description:
        "Permanently deletes a conversion rule. Use `ads.listRules` to find its id first. Still allowed on a workspace whose plan has expired.",
      successStatus: 204,
      tags: ["Ads"],
    })
    .input(adsConversionRuleIdParams)
    .errors(possibleErrorsOnDeletingResource)
    .handler(async ({ context, input }) => {
      await adsConversionService.remove({
        id: input.id,
        workspaceId: context.workspace.id,
      })
    }),

  suggestRules: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/conversion-rules/suggestions",
      summary: "Suggest Ads conversion rules for destination",
      description:
        "Lists the rules your other destinations use that this destination does not have yet, most used first (at most 10), each with `usedByCount`; a workspace with no rules gets a ready-made starter. Use it after connecting a new destination, then apply the ones you want with `ads.batchCreateRules`. Nothing is created by this call. The destination comes from `conversionDestinations.list`.",
      tags: ["Ads"],
    })
    .input(suggestAdsConversionRulesPublicRequest)
    .output(suggestAdsConversionRulesPublicResponse)
    .errors(possibleErrorsOnSuggestingConversionRules)
    .handler(async ({ context, input }) => ({
      data: await suggestRulesForDestination({
        workspaceId: context.workspace.id,
        destinationKey: input.destinationKey,
      }),
    })),

  listRuleStats: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/conversion-rules/stats",
      summary: "Get what each Ads conversion rule sent",
      description:
        "One entry per rule (`ads.listRules`): the events it sent, skipped and failed in the last 30 days, why most were skipped (`mainSkipReason`, e.g. `noClickId` for a customer who did not come from an ad), the last time it sent, and who last edited it. Use it to see which rules do their job. Test sends are excluded from these workspace statistics; Meta may still use them for ad measurement. Read events behind a rule with `conversionEvents.list` and its `ruleId` filter.",
      tags: ["Ads"],
    })
    .input(z.object({}))
    .output(z.object({ data: z.array(conversionRuleStatSchema) }))
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context }) => ({
      data: await listRuleStats(context.workspace.id),
    })),

  batchCreateRules: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/conversion-rules/batch",
      summary: "Create Ads conversion rule on several destinations",
      description:
        "Creates the same rule on up to 50 named destinations (`destinationKeys` from `conversionDestinations.list`), one independent rule each, and answers one result per destination: `created`, `alreadyExists` (an equivalent rule is already there, nothing is created) or `rejected` with a code such as `destinationNotFound`, `destinationNotConnected` or `templateNotInDestination` (a template trigger names a template of another destination). One bad destination never stops the others, and repeating the call is safe: it reports `alreadyExists`. Destinations you connect later are not included. After creation each rule is edited, toggled and deleted on its own. Pass `dryRun: true` to see per destination what the call would do (`wouldCreate`, `alreadyExists` or `rejected`) without creating anything. Refused on a workspace whose plan has expired.",
      tags: ["Ads"],
    })
    .input(batchCreateAdsConversionRulesPublicRequest)
    .output(batchCreateAdsConversionRulesPublicResponse)
    .errors(possibleErrorsOnCreatingResource)
    .handler(async ({ context, input }) => ({
      results: await batchCreate(
        { ...input, workspaceId: context.workspace.id },
        API_RULE_EDITOR,
      ),
    })),

  testRule: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/conversion-rules/{id}/test",
      // Posts to Meta Test Events, so an agent confirms it with the person first.
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
      summary: "Test Ads conversion rule",
      description:
        "Sends what the rule would report (its event, with its fixed value, or a sample value of 100 for an order-total rule) to Meta Test Events for one contact, so you can watch it arrive in Events Manager → Test events. Pass `testEventCode` (the code Events Manager shows): it is used for this call only and never stored, and Meta receives a real event and may use it for targeting and ad measurement. Use test codes only for testing and remove them when done. `contact` is the customer the test is about (`id:…`, `phone:…` or `email:…`); the contact must have a conversation with the rule's destination that can carry the event, else the call fails with `contactNoConversation` (422); a contact that does not exist is `contactNotFound` (404). No conversion is recorded in this workspace. Refused on a workspace whose plan has expired.",
      tags: ["Ads"],
    })
    .input(
      adsConversionRuleIdParams.extend(
        testAdsConversionRulePublicRequest.shape,
      ),
    )
    .output(testAdsConversionRulePublicResponse)
    .errors(possibleErrorsOnTestingConversionsDestination)
    .handler(async ({ context, input }) => {
      await assertConversionEventsSendNotRateLimited(
        context.workspace.id,
        context.resHeaders,
      )
      try {
        const { contactId } = await testAdsConversionRule({
          ...input,
          workspaceId: context.workspace.id,
        })
        return { success: true as const, contactId }
      } catch (error) {
        throwCapiTestEventRefusal(error)
      }
    }),
}

const adsAnalyticsPublicRouter = {
  getFunnel: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/funnel",
      summary: "Get ad conversion funnel",
      description:
        "Returns aggregate CTWA/CTM/CTID conversion funnel counts (conversations, leads, purchases, revenue) for one ad. Use `ads.getFunnelTimeseries` for a daily breakdown instead.",
      tags: ["Ads"],
    })
    .input(getCtwaFunnelPublicRequest)
    .output(ctwaFunnelPublicResponse)
    .errors(possibleErrorsOnAdsRange)
    .handler(async ({ context, input }) =>
      getCtwaFunnel({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),

  getFunnelTimeseries: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/funnel/timeseries",
      summary: "Get daily ad conversion funnel",
      description:
        "Returns the same conversion funnel as `ads.getFunnel`, bucketed per day for charting a trend.",
      tags: ["Ads"],
    })
    .input(getCtwaFunnelPublicRequest)
    .output(ctwaFunnelTimeseriesPublicResponse)
    .errors(possibleErrorsOnAdsRange)
    .handler(async ({ context, input }) => ({
      data: await getCtwaFunnelTimeseries({
        ...input,
        workspaceId: context.workspace.id,
      }),
    })),

  getCapiDelivery: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/capi-delivery",
      summary: "Get Conversions API delivery",
      description:
        "Returns the Conversions API delivery status breakdown (sent, pending, failed, skipped) for one ad's events.",
      tags: ["Ads"],
    })
    .input(getCtwaFunnelPublicRequest)
    .output(capiDeliverySummaryPublicResponse)
    .errors(possibleErrorsOnAdsRange)
    .handler(async ({ context, input }) =>
      getCapiDeliverySummary({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),

  listConversionExportRows: contactDataTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/conversions/export",
      summary: "Export conversion rows",
      description:
        "Returns cursor-paginated conversion/lead/purchase rows for export, contact-level. A workspace token sees unmasked contact data, so it needs the `ads` and `contacts` scopes.",
      tags: ["Ads"],
    })
    .input(listAdsConversionExportRowsPublicRequest)
    .output(listAdsConversionExportRowsPublicResponse)
    .errors(possibleErrorsOnAdsExport)
    .handler(async ({ context, input }) => {
      const { allChannels, ...rest } = input
      const { rows, hasMore } = allChannels
        ? await listAllChannelExportRows({
            ...rest,
            workspaceId: context.workspace.id,
          })
        : await listExportRows({
            ...rest,
            workspaceId: context.workspace.id,
          })
      return {
        data: rows,
        // `hasMore` comes from the repository's own over-fetch (see
        // `listExportSegmentRows`), not `rows.length === input.limit` — the
        // repository is the only layer that knows whether another page
        // exists independent of how many rows this page happened to return.
        nextAfterId: hasMore ? (rows.at(-1)?.id ?? null) : null,
      }
    }),

  listChannelAdAccounts: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/{channel}/ad-accounts",
      summary: "List channel ad accounts",
      description:
        "Lists ad accounts connected for a channel — every connected integration's ads connection plus the workspace-wide fallback, deduped. Pass `integrationId` to scope to one integration's own connection.",
      tags: ["Ads"],
    })
    .input(
      listChannelAdAccountsPublicRequestParams.extend(
        listChannelAdAccountsPublicRequest.shape,
      ),
    )
    .output(listChannelAdAccountsPublicResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const accounts = await resolveChannelAdAccountSources({
        ...input,
        workspaceId: context.workspace.id,
      })
      // `sources` is internal provenance — never put it on the wire.
      return {
        data: accounts.map(({ sources: _sources, ...account }) => account),
      }
    }),

  getAnalyticsOverview: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/analytics/overview",
      summary: "Get ad analytics overview",
      description:
        "Returns merged ads analytics (funnel plus channel spend/ROAS/CPM) for one ad, channel, account, and date range. Requires a connected ads account; use `ads.getFunnel` for a DB-only funnel without spend data.",
      tags: ["Ads"],
    })
    .input(adsAnalyticsPublicRequest)
    .output(adsAnalyticsOverviewPublicResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) =>
      adsAnalyticsService.getOverview({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),

  getAnalyticsTimeseries: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/analytics/timeseries",
      summary: "Get daily ad analytics",
      description:
        "Returns the same merged ads analytics as `ads.getAnalyticsOverview`, bucketed per day for charting a trend.",
      tags: ["Ads"],
    })
    .input(adsAnalyticsPublicRequest)
    .output(adsAnalyticsTimeseriesPublicResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => ({
      data: await adsAnalyticsService.getTimeseries({
        ...input,
        workspaceId: context.workspace.id,
      }),
    })),

  getConversion: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/conversions/{id}",
      summary: "Get Ads conversion event",
      description:
        "Returns one conversion event's full detail. Use `ads.listConversionExportRows` to find its id first.",
      tags: ["Ads"],
    })
    .input(adsConversionEventIdParams)
    .output(adsConversionEventPublicResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await adsConversionService.findWorkspaceEventForPublic({
          id: input.id,
          workspaceId: context.workspace.id,
        }),
    ),

  listCustomAudiences: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/custom-audiences",
      summary: "List custom audiences",
      description:
        "Cached from the connected ad account for a fixed period. Use `ads.listChannelAdAccounts` to find `adAccountId` first.",
      tags: ["Ads"],
    })
    .input(listCustomAudiencesPublicRequest)
    .output(listCustomAudiencesPublicResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => ({
      data: await getCachedCustomAudiences({
        workspaceId: context.workspace.id,
        adAccountId: input.adAccountId,
      }),
    })),

  // `successStatus: 202` — the sync itself runs in the worker. A
  // `read_only` token is already rejected for POST unless the path is in
  // `READ_ONLY_TOKEN_ALLOWED_POST_PATHS`
  // (`@/lib/workspace/authorize-workspace-access`), and this path is
  // deliberately NOT added there.
  startRetargetAudienceSync: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/ads/retarget-audiences",
      summary: "Sync retarget audience",
      description:
        "Queues an async sync of a retargeting audience to the ad platform. Returns immediately; the sync runs in the background.",
      successStatus: 202,
      tags: ["Ads"],
    })
    .input(startRetargetAudienceSyncPublicRequest)
    .output(startRetargetAudienceSyncPublicResponse)
    .errors(possibleErrorsOnCreatingResource)
    .handler(async ({ context, input }) =>
      adsRetargetService.startAudienceSync({
        ...input,
        workspaceId: context.workspace.id,
      }),
    ),
}

const adsReferralPublicRouter = {
  referralStats: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/referral-stats",
      summary: "Get contacts and conversions per ad",
      description:
        "Reports, for each ad contacts came from in a date range, how many contacts it reached (`anyTouchContacts`), how many came to you first through it (`firstTouchContacts`) and the lead/purchase conversions credited to its clicks. Ad ids match the `clickedAd` filter values (see `ads.listReferralAds`). Only clicks from when ad tracking began are counted, and conversions recorded before that are not linked to an ad. Narrow the range or `channel` if the request times out.",
      tags: ["Ads"],
    })
    .input(referralStatsRequest)
    .output(referralStatsResponse)
    .errors(possibleErrorsOnReporting)
    .handler(async ({ context, input }) => ({
      data: await contactReferralEventService.getAdStats({
        ...input,
        workspaceId: context.workspace.id,
      }),
    })),

  listReferralAds: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/ads/referral-ads",
      summary: "List ads contacts recently came from",
      description:
        "Lists the ads (Click-to-WhatsApp, Click-to-Messenger/Instagram and Google Ads clicks) the workspace's contacts most recently came from, newest first, with each ad's latest headline. Only recent ad activity is searched, so an older ad does not appear here; its id is still a valid `clickedAd` value. Use the returned `id` values in a `clickedAd` condition of a `contactFilter` (see `contacts.listFilterFields`, which also reports from when clicks are recorded: earlier clicks are not known) or as `adIds` of `conversations.list`. Each ad carries its ad `provider` (`meta` or `google`), and `provider` narrows the list to one ad platform; the platforms themselves are the fixed `adProviders` values of `conversations.list`.",
      tags: ["Ads"],
    })
    .input(listReferralAdsPublicRequest)
    .output(listReferralAdsPublicResponse)
    .errors(possibleErrorsOnListingResource)
    .handler(async ({ context, input }) => ({
      data: (
        await contactReferralEventService.listRecentAds({
          workspaceId: context.workspace.id,
          search: input.search || undefined,
          provider: input.provider,
          limit: input.limit,
        })
      ).map((ad) => ({ id: ad.adId, title: ad.title, provider: ad.provider })),
    })),
}

export const adsPublicRouter = {
  ...adsReportingPublicRouter,
  ...adsExportPublicRouter,
  ...adsReferralPublicRouter,
  ...adsConversionRulesPublicRouter,
  ...adsAnalyticsPublicRouter,
  ...adsCampaignPublicRouter,
  ...adsEntityManagementPublicRouter,
  ...adsStagedChangesPublicRouter,
  ...adsBreakdownPublicRouter,
  ...adsNetworkHistoryPublicRouter,
  ...adsCreateRequestsPublicRouter,
  ...adsTrackingLinksPublicRouter,
  ...adsSyncPublicRouter,
  ...adsLeadsPublicRouter,
  ...adsLeadSignalsPublicRouter,
  ...adsLeadFormsPublicRouter,
  ...adsCampaignTreePublicRouter,
  ...adsSavedViewsPublicRouter,
  ...adsNotRunningPublicRouter,
  ...adsAttentionPublicRouter,
}
