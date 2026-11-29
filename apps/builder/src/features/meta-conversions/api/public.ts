import {
  conversationService,
  getManualEvent,
  sendManualEvent,
} from "@chatbotx.io/business"
import { notFoundException } from "@chatbotx.io/business/errors"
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
        "Sends one conversion signal (Purchase, LeadSubmitted or an order-status event) about a contact to Meta through the Conversions API of the contact's Messenger, Instagram or WhatsApp inbox, the same signal members send from the Inbox. Resolve the contact with `contacts.get` first. Order events need `value` (and `currency`, which defaults to the workspace currency); LeadSubmitted needs `email` or `phone`. The inbox must have a connected Conversions API (see `channelIntegrations`), and WhatsApp contacts need a click-to-WhatsApp ad click. Unlike flow and trigger events, the event is never capped per day. Delivery is synchronous: the call sends the event to Meta (waiting up to about 10 seconds) and returns the final result: `status` `sent`, or `failed`/`skipped_*` with a `failureReason`. There is no automatic retry; after a failure send again with a new `idempotencyKey`. `failureReason` `outcomeUnknown` means Meta did not answer in time and may already have the event: check Events Manager, do not resend blindly. Pass `idempotencyKey` (or the `Idempotency-Key` header) to make a retry of the same request safe: a repeated key returns the stored outcome (`duplicate: true`) and never sends again, even after the generic header replay has expired. The body `idempotencyKey` wins when both are sent.",
      successStatus: 201,
      tags: ["Meta Conversions API"],
    })
    .input(createMetaCapiEventRequest)
    .output(createMetaCapiEventResponse)
    .errors(possibleErrorsOnSendingMetaCapiEvent)
    .handler(async ({ context, input }) => {
      const contactId = await contactIdFor(context, input.identifier)
      // Read-only resolution: `resolveContactInboxForSend` opens an email
      // thread for an SMTP inbox, and a signal on one is refused anyway.
      const conversation = await conversationService.findByContactWithInboxes({
        contactId,
        workspaceId: context.workspace.id,
      })
      if (!conversation) {
        throw notFoundException("Conversation not found")
      }
      const contactInbox =
        await conversationService.resolveContactInboxForConversation({
          conversation,
          workspaceId: context.workspace.id,
          inboxId: input.inboxId,
        })
      // The header alone is durable too: it is turned into an event key scoped to
      // the caller's credential, so a retry after the 5-minute in-flight claim
      // expires (or while Redis is down) still finds the first event.
      const idempotencyKey =
        input.idempotencyKey ??
        (await headerIdempotencyKey({
          headers: context.headers,
          apiCredentialId: context.apiCredentialId,
        }))
      return await sendManualEvent({
        workspace: context.workspace,
        contactInbox,
        eventName: input.eventName,
        value: input.value,
        currency: input.currency,
        orderId: input.orderId,
        email: input.email,
        phone: input.phone,
        idempotencyKey,
        createdById: resolveSenderForCaller(context)?.id,
        conversationId: conversation.id,
      })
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
