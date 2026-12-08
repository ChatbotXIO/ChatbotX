import { getManualEvent } from "@chatbotx.io/business"
import { notFoundException } from "@chatbotx.io/business/errors"
import { assertNoIdempotencyKeyOnCheck } from "@/features/conversions/lib/check-send-guard"
import { resolveContactDestination } from "@/features/conversions/lib/contact-destination"
import { dispatchContactEvent } from "@/features/conversions/lib/dispatch-contact-event"
import { assertConversionEventsSendNotRateLimited } from "@/features/conversions/lib/rate-limit"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnFindingResource,
  possibleErrorsOnSendingMetaCapiEvent,
} from "@/lib/orpc/orpc-error-helper"
import {
  contactIdFor,
  resolveSenderForCaller,
} from "@/lib/public-api/member-scope"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import { headerIdempotencyKey } from "../lib/header-idempotency-key"
import {
  createMetaCapiEventRequest,
  createMetaCapiEventResponse,
  getMetaCapiEventRequest,
  getMetaCapiEventResponse,
} from "../schema/manual-event"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

export const metaCapiEventsPublicRouter = {
  create: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/contacts/{identifier}/meta-capi-events",
      summary: "Send Meta Conversions API event for contact",
      description:
        "Sends one conversion signal (Purchase, LeadSubmitted or an order-status event) about a contact to Meta through the Conversions API of the contact's Messenger, Instagram or WhatsApp inbox, the same signal members send from the Inbox. Resolve the contact with `contacts.get` first. Name the event with `eventName` (the Meta name) or `event` (the friendly name, such as `purchase` or `lead`), exactly one of them. Order events need `value` (and `currency`, which defaults to the workspace currency) or an `orderNumber` that fills them from one of your orders; LeadSubmitted needs `email` or `phone`. Pass `dryRun: true` first to check that the event would go out: it stores and sends nothing and answers `ready` with the `issues` that would stop it, including `orderEventAlreadySent` when `orderNumber` names an order whose event this destination already holds (the message names the holder). A dry run is never replayed and reserves no key, so do not send an `Idempotency-Key` header with it (`dryRunNotIdempotent`); the same goes for a test send (`testNotIdempotent`). Dry runs and test sends count toward the same limit as `conversionEvents.send` (5 calls per 10 seconds per workspace). `occurredAt` says when it happened (never in the future, at most 7 days back); omitted, the event is dated now, or by the time the order reached that status when `orderNumber` is given. Pass `testEventCode` (the code Events Manager shows under Test events) to send this same event to Meta with a test code (also shown in Test events; Meta may use it for ad measurement): nothing is stored or counted in this workspace and no `idempotencyKey` or `Idempotency-Key` header applies; the answer is `dryRun: true, ready: true` with `testSent: true`, and Meta refusing it is `testEventFailed`. For a customer who is not chatting with you, use `conversionEvents.send`. The inbox must have a connected Conversions API (see `channelIntegrations`), and WhatsApp contacts need a click-to-WhatsApp ad click. Unlike flow and trigger events, the event is never capped per day. Delivery is synchronous: the call sends the event to Meta (waiting up to about 10 seconds) and returns the final result: `status` `sent`, or `failed`/`skipped_*` with a `failureReason`. There is no automatic retry; after a failure send again with a new `idempotencyKey`. With the workspace's `oncePerOrder` setting, an order event this destination already holds is refused with `orderEventAlreadySent` (409) while that earlier event is sent, still being delivered, or `outcomeUnknown`: resend that Meta event with `conversionEvents.resend` to send it again on purpose. A failed, skipped or test event of the order is replaced automatically by this send. `failureReason` `outcomeUnknown` means Meta did not answer in time and may already have the event: check Events Manager, do not resend blindly. Pass `idempotencyKey` (or the `Idempotency-Key` header) to make a retry of the same request safe: a repeated key returns the stored outcome (`duplicate: true`) and never sends again, even after the generic header replay has expired. The body `idempotencyKey` wins when both are sent.",
      successStatus: 201,
      // Delivers a real conversion to Meta (a dry run only checks, but the route
      // keeps one policy), like `conversionEvents.send`: confirmed first.
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
      tags: ["Meta Conversions API"],
    })
    .input(createMetaCapiEventRequest)
    .output(createMetaCapiEventResponse)
    .errors(possibleErrorsOnSendingMetaCapiEvent)
    .handler(async ({ context, input }) => {
      // The same pick the Conversions Send event dialog makes: read-only
      // (`resolveContactInboxForSend` opens an email thread for an SMTP inbox,
      // and a signal on one is refused anyway).
      const { conversation, contactInbox } = await resolveContactDestination(
        context,
        input.identifier,
        input.inboxId,
      )
      const event = {
        workspace: context.workspace,
        contactInbox,
        eventName: input.eventName,
        event: input.event,
        orderNumber: input.orderNumber,
        value: input.value,
        currency: input.currency,
        orderId: input.orderId,
        email: input.email,
        phone: input.phone,
        occurredAt: input.occurredAt,
      }
      assertNoIdempotencyKeyOnCheck({
        headers: context.headers,
        dryRun: input.dryRun,
        testEventCode: input.testEventCode,
      })
      if (input.dryRun || input.testEventCode) {
        // A check and a test send each call Meta or read the order, like
        // `conversionEvents.send`: they share its per-workspace limit.
        await assertConversionEventsSendNotRateLimited(
          context.workspace.id,
          context.resHeaders,
        )
      }
      const result = await dispatchContactEvent({
        event,
        conversationId: conversation.id,
        createdById: resolveSenderForCaller(context)?.id,
        dryRun: input.dryRun ?? false,
        testEventCode: input.testEventCode,
        // The header alone is durable too: it is turned into an event key scoped to
        // the caller's credential, so a retry after the 5-minute in-flight claim
        // expires (or while Redis is down) still finds the first event.
        resolveIdempotencyKey: async () =>
          input.idempotencyKey ??
          (await headerIdempotencyKey({
            headers: context.headers,
            apiCredentialId: context.apiCredentialId,
          })),
      })
      if (result.kind === "check") {
        return { dryRun: true as const, ...result.result }
      }
      if (result.kind === "test") {
        // Real send to Meta; no ChatbotX history or idempotency reservation.
        return {
          dryRun: true as const,
          ready: true,
          issues: [],
          testSent: true as const,
        }
      }
      return { dryRun: false as const, ...result.result }
    }),

  get: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/meta-capi-events/{id}",
      summary: "Get Meta Conversions API event",
      description:
        "Returns the stored outcome of an event sent with `metaCapiEvents.create` (or from the Inbox): `status`, `failureReason` when it did not reach Meta, and `sentAt`. `create` already returns the final result, so this is for reading it again later. Events produced by flows and triggers are not readable here (404).",
      tags: ["Meta Conversions API"],
    })
    .input(getMetaCapiEventRequest)
    .output(getMetaCapiEventResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const found = await getManualEvent({
        workspaceId: context.workspace.id,
        id: input.id,
      })
      if (!found) {
        throw notFoundException("Event not found")
      }
      // A member sees only events of contacts they may see; a workspace token
      // is unscoped. A contact that is gone cannot be proven visible.
      if (context.member) {
        if (!found.contactId) {
          throw notFoundException("Event not found")
        }
        await contactIdFor(context, `id:${found.contactId}`)
      }
      return found.event
    }),
}
