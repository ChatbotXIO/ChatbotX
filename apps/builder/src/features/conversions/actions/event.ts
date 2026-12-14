"use server"

import {
  conversionsErrors,
  destinationKeySchema,
  eventActionRefusalOf,
  metaCapiEventPublicId,
  resendMetaCapiEvent,
  retryConversionEvent,
  sendOfflineEvents,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import {
  adsConversionEventTypeSchema,
  metaCapiEventChannelSchema,
} from "@chatbotx.io/database/schema"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { metaCapiTestEventCodeSchema } from "@chatbotx.io/utils/meta-capi"
import { z } from "zod"
import { sendCapiTestEventFor } from "@/features/meta-conversions/lib/capi-operations"
import { publicContactIdentifier } from "@/lib/public-api/contact-identifier"
import { conversionsActionClient } from "@/lib/safe-action"
import {
  assertMayReportOrders,
  assertMayResendEvent,
  assertNotLimitedToAssignedContacts,
  contactAccessGuardFor,
  mayRetryGoogleEvent,
  memberScopeOf,
} from "../lib/caller-scope"
import {
  NotFoundWithReason,
  resolveContactDestination,
} from "../lib/contact-destination"
import { dispatchContactEvent } from "../lib/dispatch-contact-event"
import {
  assertConversionEventsSendNotRateLimited,
  isConversionEventsSendRateLimited,
} from "../lib/rate-limit"
import {
  CONTACT_NOT_FOUND_CODE,
  DESTINATION_CHANGED_CODE,
  isDeclaredRefusalCode,
  NOT_FOUND_CODE,
} from "../lib/send-refusal"
import {
  rateLimitedRefusal,
  settleSpread,
  settleTestSend,
  superAdminOnlyRefusal,
} from "../lib/settle-refusal"
import {
  conversionEventIdParams,
  resendConversionEventRequest,
  sendConversionEventsRequest,
} from "../schema/event"

// The browser twins of `conversionEvents.retry`, `.resend` and `.send`: the same
// business functions, with the signed-in member stamped where the service keeps
// an author. Reading an event needs only Conversions read access; these need
// the `conversions` permission (the action client).

/**
 * A refused retry or resend comes back as data with its stable reason (or
 * `rateLimited` when the send limit is hit), so the browser words it in the
 * member's language; any other failure is thrown. An event that does not exist
 * (the scope check reads it first) is the `notFound` refusal.
 */
const settleEventAction = <TResult extends object>(
  run: () => Promise<TResult>,
) =>
  settleSpread(run, (code, error) =>
    code === conversionsErrors.eventNotFound.code
      ? ("notFound" as const)
      : eventActionRefusalOf(error),
  )

/** The caller's reach over the event, settled like the send itself so a missing event is a refusal. */
const settleMayResendEvent = (
  ctx: Parameters<typeof assertMayResendEvent>[0],
  event: Parameters<typeof assertMayResendEvent>[1],
) =>
  settleEventAction(async () => {
    await assertMayResendEvent(ctx, event)
    return {}
  })

export const retryConversionEventAction = conversionsActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(conversionEventIdParams)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) => {
    const mayResend = await settleMayResendEvent(ctx, {
      workspaceId,
      id: parsedInput.id,
    })
    if (!mayResend.success) {
      return mayResend
    }
    if (!mayRetryGoogleEvent(ctx, parsedInput.id)) {
      return superAdminOnlyRefusal
    }
    if (await isConversionEventsSendRateLimited(workspaceId)) {
      return rateLimitedRefusal
    }
    return await settleEventAction(() =>
      retryConversionEvent({ workspaceId, id: parsedInput.id }),
    )
  })

export const resendConversionEventAction = conversionsActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(resendConversionEventRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) => {
    const mayResend = await settleMayResendEvent(ctx, {
      workspaceId,
      id: parsedInput.id,
    })
    if (!mayResend.success) {
      return mayResend
    }
    if (await isConversionEventsSendRateLimited(workspaceId)) {
      return rateLimitedRefusal
    }
    return await settleEventAction(() =>
      resendMetaCapiEvent({
        workspaceId,
        id: parsedInput.id,
        idempotencyKey: parsedInput.idempotencyKey,
        createdById: ctx.user.id,
      }),
    )
  })

/**
 * A send refused for a declared reason comes back as data with the error's
 * stable `code`, which the browser words itself (`sendRefusalOf`); any other
 * failure is thrown, so no server English reaches the UI. A bare `notFound` is
 * reported as `notFoundAs` unless the error says what is missing (`NotFoundWithReason`).
 */
const settleSend = <TResult extends object>(
  run: () => Promise<TResult>,
  notFoundAs: string = NOT_FOUND_CODE,
) =>
  settleSpread(run, (code, error) => {
    let refusal = code
    if (code === NOT_FOUND_CODE) {
      refusal = error instanceof NotFoundWithReason ? error.reason : notFoundAs
    }
    return isDeclaredRefusalCode(refusal) ? refusal : null
  })

/** In-store and offline sends (and their `dryRun` / test sends): full contact access, as the public route is unscoped. */
export const sendConversionEventsAction = conversionsActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(sendConversionEventsRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) => {
    await assertNotLimitedToAssignedContacts(ctx.workspaceMember)
    // A named contact that is not there (or outside the scope) is a 404 of its own.
    return await settleSend(async () => {
      assertMayReportOrders(
        ctx.workspaceMember,
        parsedInput.events.map((event) => event.orderNumber),
      )
      await assertConversionEventsSendNotRateLimited(workspaceId)
      return await sendOfflineEvents(
        { ...parsedInput, workspaceId, createdById: ctx.user.id },
        {
          assertContactAccess: contactAccessGuardFor(memberScopeOf(ctx)),
        },
      )
    }, CONTACT_NOT_FOUND_CODE)
  })

const MAX_IDEMPOTENCY_KEY_LENGTH = 255

const sendContactEventInput = z.object({
  contactId: zodBigintAsString(),
  /** The destination the dialog showed: refused when the customer's latest conversation is now elsewhere. */
  expectedDestinationKey: destinationKeySchema,
  event: adsConversionEventTypeSchema,
  /** An order of the workspace: fills the value, currency and products, so no value is sent with it. */
  orderNumber: z.number().int().positive().optional(),
  value: z.string().trim().optional(),
  currency: z.string().trim().optional(),
  /** A lead is matched by a phone or email the customer gave. */
  email: z.string().trim().optional(),
  phone: z.string().trim().optional(),
  /** When it happened; omitted: now, or the order's own time for an order event. */
  occurredAt: z.coerce.date().optional(),
  /** True checks whether the send would go out; nothing is stored or sent. */
  dryRun: z.boolean(),
  /** The code of Meta Events Manager's Test events: the event also appears there; Meta may use it for ad measurement. Nothing is stored in this workspace. */
  testEventCode: metaCapiTestEventCodeSchema.optional(),
  /** One key per dialog, so a double click or a retried request sends once. */
  idempotencyKey: z.string().trim().min(1).max(MAX_IDEMPOTENCY_KEY_LENGTH),
})

/**
 * Reports one event about a customer who chats with the workspace, through the
 * inbox of their latest conversation: the browser twin of
 * `metaCapiEvents.create` (same business functions, `dryRun` and the test code
 * included), with the customer inside the member's contact scope. It sends only
 * through the destination the dialog showed.
 */
export const sendConversionContactEventAction = conversionsActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(sendContactEventInput)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) =>
    settleSend(async () => {
      assertMayReportOrders(ctx.workspaceMember, [parsedInput.orderNumber])
      if (parsedInput.dryRun || parsedInput.testEventCode) {
        // A check and a test send each read the order or call Meta: the same
        // per-workspace limit as the public route.
        await assertConversionEventsSendNotRateLimited(workspaceId)
      }
      const { conversation, contactInbox, destinationKey } =
        await resolveContactDestination(
          memberScopeOf(ctx),
          `id:${parsedInput.contactId}`,
        )
      if (destinationKey !== parsedInput.expectedDestinationKey) {
        throw new ChatbotXException(
          "The customer's latest conversation is on another destination.",
          DESTINATION_CHANGED_CODE,
          409,
        )
      }
      const result = await dispatchContactEvent({
        event: {
          workspace: ctx.workspace,
          contactInbox,
          event: parsedInput.event,
          orderNumber: parsedInput.orderNumber,
          value: parsedInput.value,
          currency: parsedInput.currency,
          email: parsedInput.email,
          phone: parsedInput.phone,
          occurredAt: parsedInput.occurredAt,
        },
        conversationId: conversation.id,
        createdById: ctx.user.id,
        dryRun: parsedInput.dryRun,
        testEventCode: parsedInput.testEventCode,
        resolveIdempotencyKey: () => parsedInput.idempotencyKey,
      })
      if (result.kind === "check") {
        return { kind: "check" as const, destinationKey, ...result.result }
      }
      if (result.kind === "test") {
        return { kind: "test" as const, destinationKey }
      }
      return {
        kind: "sent" as const,
        destinationKey,
        ...result.result,
        // The id the Conversions routes and the event drawer use.
        eventId: metaCapiEventPublicId(result.result.id),
      }
    }),
  )

/**
 * Posts one sample Purchase to Meta Test Events for a destination, the browser
 * twin of `{channel}Channels.sendCapiTestEvent`: a member holding `conversions`
 * may test, naming a contact inside their scope (a customer must always be chosen:
 * omitted is `sampleCustomerRequired`). The code applies to this send only. A raw
 * messaging id (PSID, phone number) is not accepted here; the super-admin test
 * card keeps it.
 */
export const sendConversionTestEventAction = conversionsActionClient
  .bindArgsSchemas([zodBigintAsString(), zodBigintAsString()])
  .inputSchema(
    z
      .object({
        channel: metaCapiEventChannelSchema,
        testEventCode: metaCapiTestEventCodeSchema,
        // The seller always chooses the test customer; there is no automatic pick.
        contact: publicContactIdentifier,
      })
      .strict(),
  )
  .action(
    async ({
      bindArgsParsedInputs: [workspaceId, integrationId],
      parsedInput,
      ctx,
    }) =>
      settleTestSend(workspaceId, async () => {
        const { contactId } = await sendCapiTestEventFor({
          ...parsedInput,
          workspaceId,
          integrationId,
          assertContactAccess: contactAccessGuardFor(memberScopeOf(ctx)),
        })
        return { contactId }
      }),
  )
