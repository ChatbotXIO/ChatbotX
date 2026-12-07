import {
  adsConversionService,
  conversionDestinationItemWithTestCodeSchema,
  conversionEventDetailSchema,
  conversionRuleStatSchema,
  conversionsService,
  customerSendBlocker,
  listRuleStats,
  orderService,
  suggestRulesForDestination,
  suggestRulesForDestinations,
  withRuleDestinations,
} from "@chatbotx.io/business"
import {
  resolveRuleTriggerLabels,
  ruleTriggerLabelsInput,
  searchRuleOptions,
  searchRuleOptionsInput,
} from "@chatbotx.io/business/ads-conversion/rule-options"
import { suggestAdsConversionRulesBatchInput } from "@chatbotx.io/business/ads-conversion/schema"
import {
  getConversionImportView,
  listConversionImportsView,
} from "@chatbotx.io/business/import/conversion-event-import-view"
import { hasWorkspacePermission } from "@chatbotx.io/business/workspace-member/permissions"
import { metaCapiChannelSchema } from "@chatbotx.io/utils/meta-capi"
import { z } from "zod"
import {
  adsConversionRuleListResource,
  suggestAdsConversionRulesPublicRequest,
  suggestAdsConversionRulesPublicResponse,
} from "@/features/ads/schema/public"
import { canViewContactEmailAndPhone } from "@/features/contacts/permissions"
import { listContactImportsPublicRequest } from "@/features/import/schema/public"
import { publicListResponse } from "@/lib/public-api/list"
import {
  workspaceAuthorizedMidddleware,
  workspaceConversionsReadMiddleware,
  workspacePermissionMiddleware,
} from "@/middlewares/auth"
import { authorizedAPI } from "@/orpc"
import {
  contactAccessGuardFor,
  limitActionsToCallerScope,
  memberScopeOf,
} from "../lib/caller-scope"
import { resolveContactDestination } from "../lib/contact-destination"
import {
  conversionDestinationKeyParams,
  listConversionDestinationsRequest,
  listConversionDestinationsResponse,
} from "../schema/destination"
import {
  CONTACT_ORDERS_LIMIT,
  contactDestinationResponse,
  conversionContactParams,
  conversionEventIdParams,
  listContactOrdersResponse,
  listConversionEventsPageRequest,
  listConversionEventsResponse,
} from "../schema/event"
import {
  conversionEventImportIdParams,
  conversionEventImportResource,
} from "../schema/import"
import {
  conversionsOverviewResponse,
  destinationStatusCountsSchema,
  getConversionsOverviewPageRequest,
} from "../schema/overview"
import { conversionSettingsResponse } from "../schema/settings"

const TAGS = ["Conversions"]
const BASE = "/workspaces/{workspaceId}/conversions"

const withWorkspaceId = { workspaceId: z.string() }

const idLabelSchema = z.object({ id: z.string(), name: z.string() })

/**
 * Reads behind the Conversions pages. Each needs Conversions read access
 * (`analytics`, `conversions` or `superAdmin`: `hasConversionsReadAccess`).
 * Writes, and the import wizard's file reads (template, headers: they pull the
 * Node-only file parsers, which must stay out of this Edge-traced router,
 * invariant 25), are server actions (`../actions`). Both call the
 * same business functions as the `/v1/conversion*` public routes, so the only
 * thing decided here is who may call and which fields they may see: email and
 * phone in a search follow the member's own `emailAndPhone` permission, never
 * the request.
 */
const readAPI = authorizedAPI

export const conversionsAuthenticatedAPI = {
  getOverview: readAPI
    .route({
      method: "GET",
      path: `${BASE}/overview`,
      summary: "Get the Conversions overview",
      tags: TAGS,
    })
    .input(getConversionsOverviewPageRequest.extend(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceConversionsReadMiddleware, (input) => input.workspaceId)
    .output(conversionsOverviewResponse)
    .handler(async ({ input }) => await conversionsService.getOverview(input)),

  listDestinations: readAPI
    .route({
      method: "GET",
      path: `${BASE}/destinations`,
      summary: "List conversion destinations with their setup state",
      tags: TAGS,
    })
    .input(listConversionDestinationsRequest.extend(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceConversionsReadMiddleware, (input) => input.workspaceId)
    .output(listConversionDestinationsResponse)
    .handler(async ({ input }) => {
      const { items, nextCursor } =
        await conversionsService.listDestinations(input)
      return { data: items, nextCursor }
    }),

  getDestinationCounts: readAPI
    .route({
      method: "GET",
      path: `${BASE}/destination-counts`,
      summary: "Count destinations per state",
      description:
        "Destinations per state, each counted once: the Overview status strip and the Destinations chips. The same figures as `destinationStatus` of the public overview.",
      tags: TAGS,
    })
    .input(z.object(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceConversionsReadMiddleware, (input) => input.workspaceId)
    .output(destinationStatusCountsSchema)
    .handler(
      async ({ input }) =>
        (
          await conversionsService.countDestinationsByClassification(
            input.workspaceId,
          )
        ).byClassification,
    ),

  getDestination: readAPI
    .route({
      method: "GET",
      path: `${BASE}/destinations/{destinationKey}`,
      summary: "Get one conversion destination with its setup steps",
      tags: TAGS,
    })
    .input(conversionDestinationKeyParams.extend(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceConversionsReadMiddleware, (input) => input.workspaceId)
    .output(conversionDestinationItemWithTestCodeSchema)
    .handler(
      async ({ input, context }) =>
        await conversionsService.getDestination({
          ...input,
          // The Page-wide test code goes only to who may edit it (super admin);
          // every other reader gets `testModeOn` alone.
          includeTestEventCode: hasWorkspacePermission(
            context.workspaceMember.permissions,
            "superAdmin",
          ),
        }),
    ),

  listEvents: readAPI
    .route({
      method: "GET",
      path: `${BASE}/events`,
      summary: "List conversion events",
      tags: TAGS,
    })
    .input(listConversionEventsPageRequest.extend(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceConversionsReadMiddleware, (input) => input.workspaceId)
    .output(listConversionEventsResponse)
    .handler(async ({ input, context }) => {
      const { items, nextCursor } = await conversionsService.listEvents({
        ...input,
        includeEmailAndPhone: canViewContactEmailAndPhone(
          context.workspaceMember.permissions,
        ),
      })
      return { data: items, nextCursor }
    }),

  getEvent: readAPI
    .route({
      method: "GET",
      path: `${BASE}/events/{id}`,
      summary: "Get one conversion event",
      tags: TAGS,
    })
    .input(conversionEventIdParams.extend(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceConversionsReadMiddleware, (input) => input.workspaceId)
    .output(conversionEventDetailSchema)
    .handler(
      async ({ input, context }) =>
        await limitActionsToCallerScope(
          context,
          await conversionsService.getEventDetail(input),
        ),
    ),

  getContactDestination: readAPI
    .route({
      method: "GET",
      path: `${BASE}/contact-destination`,
      summary: "Get the destination a chat customer's event goes through",
      description:
        "The destination of the customer's latest conversation: the one a chat event would be sent through, and that conversation. Needs the `conversions` permission, as sending does. A customer who never chatted is a 404.",
      tags: TAGS,
    })
    .input(conversionContactParams.extend(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("conversions"),
      (input) => input.workspaceId,
    )
    .output(contactDestinationResponse)
    .handler(async ({ input, context }) => {
      const { destinationKey, conversation, contactInbox } =
        await resolveContactDestination(
          memberScopeOf(context),
          `id:${input.contactId}`,
        )
      const channel = metaCapiChannelSchema.safeParse(contactInbox.channel)
      return channel.success
        ? {
            destinationKey,
            conversationId: conversation.id,
            blocker: customerSendBlocker(channel.data, contactInbox),
          }
        : {
            // No destination exists for a channel Conversions API does not cover.
            destinationKey: null,
            conversationId: conversation.id,
            blocker: "channelUnsupported" as const,
          }
    }),

  listContactOrders: readAPI
    .route({
      method: "GET",
      path: `${BASE}/contact-orders`,
      summary: "List a customer's latest orders",
      description:
        "The Send event dialog's order picker: the newest orders of one customer the member may see, so a seller can report an order without typing its number. Needs the `conversions` and `ecommerce` permissions, as the orders list itself does.",
      tags: TAGS,
    })
    .input(conversionContactParams.extend(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(
      workspacePermissionMiddleware("conversions"),
      (input) => input.workspaceId,
    )
    .use(
      workspacePermissionMiddleware("ecommerce"),
      (input) => input.workspaceId,
    )
    .output(listContactOrdersResponse)
    .handler(async ({ input, context }) => {
      // A customer outside the member's contact scope is the same 404 a missing one gets.
      await contactAccessGuardFor(memberScopeOf(context))(input.contactId)
      const { data } = await orderService.list({
        workspaceId: input.workspaceId,
        contactId: input.contactId,
        page: 1,
        perPage: CONTACT_ORDERS_LIMIT,
      })
      return {
        data: data.map(
          ({ id, number, status, total, currency, createdAt, itemCount }) => ({
            id,
            number,
            status,
            total,
            currency,
            createdAt,
            itemCount,
          }),
        ),
      }
    }),

  getSettings: readAPI
    .route({
      method: "GET",
      path: `${BASE}/settings`,
      summary: "Get the Conversions settings",
      tags: TAGS,
    })
    .input(z.object(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceConversionsReadMiddleware, (input) => input.workspaceId)
    .output(conversionSettingsResponse)
    .handler(
      async ({ input }) =>
        await conversionsService.getSettings(input.workspaceId),
    ),

  listRules: readAPI
    .route({
      method: "GET",
      path: `${BASE}/rules`,
      summary: "List Auto send rules",
      tags: TAGS,
    })
    .input(z.object(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceConversionsReadMiddleware, (input) => input.workspaceId)
    .output(z.object({ data: z.array(adsConversionRuleListResource) }))
    .handler(async ({ input }) => ({
      data: await withRuleDestinations(
        input.workspaceId,
        await adsConversionService.list({ workspaceId: input.workspaceId }),
      ),
    })),

  listRuleStats: readAPI
    .route({
      method: "GET",
      path: `${BASE}/rules/stats`,
      summary: "Get what each Auto send rule sent",
      tags: TAGS,
    })
    .input(z.object(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceConversionsReadMiddleware, (input) => input.workspaceId)
    .output(z.object({ data: z.array(conversionRuleStatSchema) }))
    .handler(async ({ input }) => ({
      data: await listRuleStats(input.workspaceId),
    })),

  searchRuleOptions: readAPI
    .route({
      method: "GET",
      path: `${BASE}/rules/options`,
      summary: "Search the tags, keywords or templates a rule can name",
      description:
        "A page of the values a rule trigger can be picked from, filtered by what the member typed: the same searches as `tags.list`, `automatedResponses.list` and the destination's template list.",
      tags: TAGS,
    })
    .input(searchRuleOptionsInput.extend(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceConversionsReadMiddleware, (input) => input.workspaceId)
    .output(z.object({ data: z.array(idLabelSchema) }))
    .handler(async ({ input }) => ({ data: await searchRuleOptions(input) })),

  getRuleTriggerLabels: readAPI
    .route({
      method: "GET",
      path: `${BASE}/rules/trigger-labels`,
      summary: "Name the tags, keywords and templates rules point at",
      description:
        "Names for ids, one keyed read per kind however many rules there are.",
      tags: TAGS,
    })
    .input(ruleTriggerLabelsInput.extend(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceConversionsReadMiddleware, (input) => input.workspaceId)
    .output(
      z.object({
        tags: z.array(idLabelSchema),
        keywords: z.array(idLabelSchema),
        templates: z.array(idLabelSchema),
      }),
    )
    .handler(async ({ input }) => await resolveRuleTriggerLabels(input)),

  suggestRules: readAPI
    .route({
      method: "GET",
      path: `${BASE}/rules/suggestions`,
      summary: "Suggest the rules other destinations use",
      tags: TAGS,
    })
    .input(suggestAdsConversionRulesPublicRequest.extend(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceConversionsReadMiddleware, (input) => input.workspaceId)
    .output(suggestAdsConversionRulesPublicResponse)
    .handler(async ({ input }) => ({
      data: await suggestRulesForDestination(input),
    })),

  suggestRulesForDestinations: readAPI
    .route({
      method: "GET",
      path: `${BASE}/rules/suggestions/batch`,
      summary:
        "Suggest the rules other destinations use, for several destinations at once",
      description:
        "The bulk connect step's one read: `suggestRules` for up to 50 destinations in a fixed number of queries. A key that names no destination of the workspace answers `suggestions: null`.",
      tags: TAGS,
    })
    .input(suggestAdsConversionRulesBatchInput.extend(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceConversionsReadMiddleware, (input) => input.workspaceId)
    .output(
      z.object({
        data: z.array(
          z.object({
            destinationKey: z.string(),
            suggestions: z
              .array(suggestAdsConversionRulesPublicResponse.shape.data.element)
              .nullable(),
          }),
        ),
      }),
    )
    .handler(async ({ input }) => ({
      data: await suggestRulesForDestinations(input),
    })),

  listImports: readAPI
    .route({
      method: "GET",
      path: `${BASE}/imports`,
      summary: "List conversion imports",
      tags: TAGS,
    })
    .input(listContactImportsPublicRequest.extend(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceConversionsReadMiddleware, (input) => input.workspaceId)
    .output(publicListResponse(conversionEventImportResource))
    .handler(async ({ input }) => await listConversionImportsView(input)),

  getImport: readAPI
    .route({
      method: "GET",
      path: `${BASE}/imports/{id}`,
      summary: "Get one conversion import with its counts and error sample",
      tags: TAGS,
    })
    .input(conversionEventImportIdParams.extend(withWorkspaceId))
    .use(workspaceAuthorizedMidddleware, (input) => input.workspaceId)
    .use(workspaceConversionsReadMiddleware, (input) => input.workspaceId)
    .output(conversionEventImportResource)
    .handler(async ({ input }) => await getConversionImportView(input)),
}
