import {
  previewManualEvent,
  sendManualEvent,
  sendManualTestEvent,
} from "@chatbotx.io/business"

type ContactEvent = Omit<
  Parameters<typeof sendManualTestEvent>[0],
  "testEventCode" | "idempotencyKey" | "createdById" | "conversationId"
>

type DispatchContactEventInput = {
  event: ContactEvent
  conversationId: string
  createdById: string | undefined
  /** True checks whether the event would go out; nothing is stored or sent. */
  dryRun: boolean
  /** Sends the event to Meta with a test code (also shown in Test events; Meta may use it for ad measurement); nothing is stored and no key applies. */
  testEventCode: string | undefined
  /** Read only when the event is really sent, so a check or a test never reads or reserves a key. */
  resolveIdempotencyKey: () => string | undefined | Promise<string | undefined>
}

/**
 * The one dispatch of an event about a customer who chats with the workspace, shared
 * by `metaCapiEvents.create` and the Conversions Send event action: a check
 * (`dryRun`), a test send (`testEventCode`), or the real send.
 */
export async function dispatchContactEvent({
  event,
  conversationId,
  createdById,
  dryRun,
  testEventCode,
  resolveIdempotencyKey,
}: DispatchContactEventInput) {
  if (dryRun) {
    return { kind: "check" as const, result: await previewManualEvent(event) }
  }
  if (testEventCode) {
    await sendManualTestEvent({ ...event, testEventCode })
    return { kind: "test" as const }
  }
  return {
    kind: "sent" as const,
    result: await sendManualEvent({
      ...event,
      idempotencyKey: await resolveIdempotencyKey(),
      createdById,
      conversationId,
    }),
  }
}
