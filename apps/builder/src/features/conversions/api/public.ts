import {
  conversionDestinationItemSchema,
  conversionEventDetailSchema,
  conversionsService,
  resendMetaCapiEvent,
  retryConversionEvent,
  sendOfflineEvents,
} from "@chatbotx.io/business"
import { headerIdempotencyKey } from "@/features/meta-conversions/lib/header-idempotency-key"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnMutatingResource,
} from "@/lib/orpc/orpc-error-helper"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { assertNoIdempotencyKeyOnCheck } from "../lib/check-send-guard"
import {
  possibleErrorsOnFindingConversionDestination,
  possibleErrorsOnFindingConversionEvent,
  possibleErrorsOnListingConversionDestinations,
  possibleErrorsOnListingConversionEvents,
  possibleErrorsOnReadingConversionRange,
  possibleErrorsOnRetryingConversionEvent,
  possibleErrorsOnSendingConversionEvents,
} from "../lib/error-sets"
import { assertConversionEventsSendNotRateLimited } from "../lib/rate-limit"
import {
  conversionDestinationKeyParams,
  listConversionDestinationsRequest,
  listConversionDestinationsResponse,
} from "../schema/destination"
import {
  conversionEventActionResponse,
  conversionEventIdParams,
  listConversionEventsRequest,
  listConversionEventsResponse,
  resendConversionEventRequest,
  sendConversionEventsRequest,
  sendConversionEventsResponse,
} from "../schema/event"
import {
  conversionsOverviewResponse,
  getConversionsOverviewRequest,
} from "../schema/overview"
import {
  conversionSettingsResponse,
  updateConversionSettingsRequest,
} from "../schema/settings"
import { conversionEventImportsPublicRouter } from "./public-imports"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

const TAGS = ["Conversions"]

export const conversionsPublicRouter = {
  getOverview: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversions/overview",
      summary: "Get conversions overview",
      description:
        "Everything the Conversions overview shows in one call: events by status, purchases, leads and value per currency against the previous period, a daily series in the workspace time zone, a breakdown by event and by source, and how many destinations are in each state. Defaults to the last 30 days; the range reaches back 13 months at most. A part that could not be read is left out of the figures and reported in `sources` with `status: error`, so check it before trusting a total.",
      tags: TAGS,
    })
    .input(getConversionsOverviewRequest)
    .output(conversionsOverviewResponse)
    .errors(possibleErrorsOnReadingConversionRange)
    .handler(
      async ({ context, input }) =>
        await conversionsService.getOverview({
          ...input,
          workspaceId: context.workspace.id,
        }),
    ),
}

export const conversionSettingsPublicRouter = {
  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversions/settings",
      summary: "Get conversion settings",
      description:
        "Returns the workspace's Conversions settings: `orderEventDedup`, whether one order's event reaches a destination once however it is sent (`oncePerOrder`, the default) or once per way of sending (`perSource`). Change it with `conversionSettings.update`.",
      tags: TAGS,
    })
    .output(conversionSettingsResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context }) =>
        await conversionsService.getSettings(context.workspace.id),
    ),

  update: workspaceTokenAuthAPI
    .route({
      method: "PATCH",
      path: "/v1/conversions/settings",
      summary: "Update conversion settings",
      description:
        "Changes the workspace's Conversions settings; only the fields you send change. `orderEventDedup: oncePerOrder` stops a second send of the same order event to a destination (it answers `alreadySent`); `perSource` lets each way of sending decide for itself. Events sent before the change are not re-examined: switching to `oncePerOrder` does not block an order event that `perSource` already sent. Returns the settings as they are now.",
      tags: TAGS,
    })
    .input(updateConversionSettingsRequest)
    .output(conversionSettingsResponse)
    .errors(possibleErrorsOnMutatingResource)
    .handler(
      async ({ context, input }) =>
        await conversionsService.updateSettings(context.workspace.id, input),
    ),
}

export const conversionDestinationsPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversion-destinations",
      summary: "List conversion destinations",
      description:
        "Lists every place conversions are sent to (Meta Pages and WhatsApp numbers, and Google Ads) with a plain state (`classification`), the setup step it is stuck on and how to fix it, events sent and failed, Auto send rules and ad customers. Needs-attention destinations come first; sort by `adCustomers` to find the ones worth connecting. Each item carries `destinationKey` for the other Conversions routes and the channel integration `id` for the `{channel}Channels` Conversions API routes. Returns `{ data, nextCursor }`; pass `nextCursor` back as `cursor` with the same filters.",
      tags: TAGS,
    })
    .input(listConversionDestinationsRequest)
    .output(listConversionDestinationsResponse)
    .errors(possibleErrorsOnListingConversionDestinations)
    .handler(async ({ context, input }) => {
      const { items, nextCursor } = await conversionsService.listDestinations({
        ...input,
        workspaceId: context.workspace.id,
      })
      return { data: items, nextCursor }
    }),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversion-destinations/{destinationKey}",
      summary: "Get conversion destination",
      description:
        "Returns one destination with its setup steps, counts and Auto send rules. Use `conversionDestinations.list` to find its `destinationKey` first. A key of a destination that no longer exists, such as `meta:{channel}:integration:{id}` in an old event, returns 404; its events are still listed by `conversionEvents.list`.",
      tags: TAGS,
    })
    .input(conversionDestinationKeyParams)
    .output(conversionDestinationItemSchema)
    .errors(possibleErrorsOnFindingConversionDestination)
    .handler(
      async ({ context, input }) =>
        await conversionsService.getDestination({
          workspaceId: context.workspace.id,
          destinationKey: input.destinationKey,
        }),
    ),
}

export const conversionEventsPublicRouter = {
  list: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversion-events",
      summary: "List conversion events",
      description:
        "Lists the conversion events of every platform in one list, newest first: sent by hand, by Auto send rules, flows, triggers, imports or the API, plus Google Ads conversions and TikTok events (`platform: tiktok`, read-only: no retry or resend; a TikTok event has no destination of `conversionDestinations.list`, no normalized event and no rule, so filtering by any of those leaves them out). Each item says its destination, event, origin, status and, for a skipped event, why. Defaults to the last 30 days; the range reaches back 13 months at most. `search` finds events by customer name, email or phone, or by order number: it matches the workspace's contacts, so an in-store customer who never chatted and has no contact is found only through an event sent for a linked contact, or by the order number. Returns `{ data, nextCursor }`; pass `nextCursor` back as `cursor` with the same filters, or the call fails with `cursorFilterMismatch`.",
      tags: TAGS,
    })
    .input(listConversionEventsRequest)
    .output(listConversionEventsResponse)
    .errors(possibleErrorsOnListingConversionEvents)
    .handler(async ({ context, input }) => {
      const { items, nextCursor } = await conversionsService.listEvents({
        ...input,
        workspaceId: context.workspace.id,
        includeEmailAndPhone: true,
      })
      return { data: items, nextCursor }
    }),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversion-events/{id}",
      summary: "Get conversion event",
      description:
        "Returns one conversion event of any platform with its status and, when it did not go out, why. Besides what the list returns it carries the order lines (`products`), the stored error text (`errorCode`), the import row, the copies a resend made (`resentAs`), the customer's latest conversation and `actions`: whether `conversionEvents.retry` and `conversionEvents.resend` are open for this event now, and the `reason` when not. Use `conversionEvents.list` to find its id first; ids start with `mc_` (Meta), `ac_` (Auto send), `ga_` (Google Ads) or `tt_` (TikTok).",
      tags: TAGS,
    })
    .input(conversionEventIdParams)
    .output(conversionEventDetailSchema)
    .errors(possibleErrorsOnFindingConversionEvent)
    .handler(
      async ({ context, input }) =>
        await conversionsService.getEventDetail({
          workspaceId: context.workspace.id,
          id: input.id,
        }),
    ),

  retry: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversion-events/{id}/retry",
      // Sends to Meta, so an agent confirms it with the person first.
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
      summary: "Retry failed conversion event",
      description:
        "Sends a failed event again, once. A Meta event (`mc_…` id from `conversionEvents.list`) is retried within the age Meta accepts (7 days; 62 days for an in-store sale); a failed Google Ads conversion (`ga_…`) is sent to Google again as a new attempt. Any other id (`ac_…` Auto send, `tt_…` TikTok), an event that is not failed, one past its window or one whose outcome is unknown returns `notRetryable` with the reason in `data.reason`. For an event whose outcome is unknown check Events Manager first, then use `conversionEvents.resend`. Returns right away with the event now pending; read its result with `conversionEvents.get`.",
      tags: TAGS,
    })
    .input(conversionEventIdParams)
    .output(conversionEventActionResponse)
    .errors(possibleErrorsOnRetryingConversionEvent)
    .handler(async ({ context, input }) => {
      await assertConversionEventsSendNotRateLimited(
        context.workspace.id,
        context.resHeaders,
      )
      return await retryConversionEvent({
        workspaceId: context.workspace.id,
        id: input.id,
      })
    }),

  resend: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversion-events/{id}/resend",
      // Sends a new conversion to Meta, so an agent confirms it with the person first.
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
      summary: "Resend conversion event",
      description:
        "Sends a copy of a finished Meta event (sent, failed or skipped) as a new event, within the age Meta accepts; the original keeps its own status. Only Meta events (`mc_…` ids from `conversionEvents.list`) can be resent; any other id, an event still being sent, a test event or one past its window returns `notRetryable` with the reason in `data.reason`. The copy is a new conversion for Meta, so resend a sent event only on purpose. Pass `idempotencyKey` (or the `Idempotency-Key` header) to make a retry of the same request safe: a repeated key returns the first copy (`duplicate: true`) and never makes another, while without a key every call makes a new copy. Returns the copy, pending; read its result with `conversionEvents.get`.",
      tags: TAGS,
    })
    .input(resendConversionEventRequest)
    .output(conversionEventActionResponse)
    .errors(possibleErrorsOnRetryingConversionEvent)
    .handler(async ({ context, input }) => {
      await assertConversionEventsSendNotRateLimited(
        context.workspace.id,
        context.resHeaders,
      )
      return await resendMetaCapiEvent({
        workspaceId: context.workspace.id,
        id: input.id,
        // The header alone is durable too, scoped to the caller's credential.
        idempotencyKey:
          input.idempotencyKey ??
          (await headerIdempotencyKey({
            headers: context.headers,
            apiCredentialId: context.apiCredentialId,
          })),
      })
    }),

  send: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversion-events",
      // Sends real conversions to Meta (a dry run or test send aside), so an agent confirms it with the person first.
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
      summary: "Send conversion events to Meta",
      description:
        "Sends up to 100 sales or leads to Meta in one call, for customers who bought in store or are not chatting with you. Each event is `event` (`purchase`, `lead`, `orderCreated`, `orderShipped`, `orderDelivered`, `orderCanceled`, `orderReturned` or `custom` with `customName`; mapped to the Meta name for you), a `customer` (plain `email` and/or `phone`, hashed for you, or an existing `contact`), and either `orderNumber` of an order of this workspace or your own `value`, `currency` (defaults to the store currency) and `products`. `occurredAt` defaults to now and reaches back 62 days for an in-store sale (7 for a chat customer). A customer who has a conversation with the destination is sent as a chat customer (`matchedAs: chat`), anyone else as an in-store sale (`matchedAs: inStore`). Safe retries: send the same `eventId`, or an `orderNumber` or `externalOrderId`, and a repeated event is `replayed`, never sent twice, for 92 days after it was first received (a later repeat may be sent as a new event); an event that names an `orderNumber` and sends no `occurredAt` happened when that order was placed, while one with only an `eventId` or `externalOrderId` defaults to now, so send `occurredAt` when you can; with none of them `deduplicated` is false and a retry may create another conversion, and the same `eventId` with different content is rejected with `idempotencyConflict`. Pass `dryRun: true` to check everything first, or `testEventCode` to send to Meta with a test code (also shown in Test events; Meta may use it for ad measurement); neither reserves anything or is ever replayed, so do not send an `Idempotency-Key` header with them (`dryRunNotIdempotent`, `testNotIdempotent`). Returns one result per event, so a bad event never fails the others. For a customer already in a chat, `metaCapiEvents.create` also works. A workspace may make 5 calls per 10 seconds, and dry runs and test sends count too; to send many past events, use `conversionEvents.startImport` instead of looping on this route.",
      tags: TAGS,
    })
    .input(sendConversionEventsRequest)
    .output(sendConversionEventsResponse)
    .errors(possibleErrorsOnSendingConversionEvents)
    .handler(async ({ context, input }) => {
      // A dry run or a test send reserves nothing: refuse a key header before the limit is used.
      assertNoIdempotencyKeyOnCheck({
        headers: context.headers,
        dryRun: input.dryRun,
        testEventCode: input.testEventCode,
      })
      await assertConversionEventsSendNotRateLimited(
        context.workspace.id,
        context.resHeaders,
      )
      return await sendOfflineEvents({
        ...input,
        workspaceId: context.workspace.id,
      })
    }),

  ...conversionEventImportsPublicRouter,
}
