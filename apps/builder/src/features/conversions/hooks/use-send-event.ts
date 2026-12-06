import type { ConversionDestinationItem } from "@chatbotx.io/business"
import { useAction } from "next-safe-action/hooks"
import { useRef, useState } from "react"
import { useWorkspaceId } from "@/hooks/routing"
import {
  sendConversionContactEventAction,
  sendConversionEventsAction,
} from "../actions/event"
import type { SendOutcome } from "../lib/send-event"
import {
  type SendEventDraft,
  toChatEvent,
  toOfflineEvent,
} from "../lib/send-event"
import { type SendRefusal, sendRefusalOf } from "../lib/send-refusal"
import { useInvalidateConversions } from "./use-conversions"

/** Whether the event would go out as filled in, from the dry run of the same send. */
export type Readiness =
  | { state: "checking" }
  | { state: "ready" }
  | { state: "notReady"; issues: SendRefusal[] }

type UseSendEventInput = {
  draft: SendEventDraft
  destination: ConversionDestinationItem
  /** The key the first step showed; a chat event goes only there. */
  destinationKey: string
  /** One per submission, owned by the dialog: it survives Back/Next and a lost response, and changes only with the event's content. */
  submissionKey: string
}

/**
 * The dry run, the test send and the real send of one event, for a chatted or
 * an in-store customer. Both kinds go through the same calls; this hook only
 * decides which action each one is. The dialog's submission key makes a double
 * click or a repeated request send once. A refusal arrives as a stable code and is worded
 * by the browser, never shown as the server's English.
 */
export function useSendEvent({
  draft,
  destination,
  destinationKey,
  submissionKey,
}: UseSendEventInput) {
  const workspaceId = useWorkspaceId()
  const invalidate = useInvalidateConversions()
  const [readiness, setReadiness] = useState<Readiness>({ state: "checking" })
  // The dry run is the only call whose refusal means "cannot go out" rather than "did not go out".
  const isChecking = useRef(true)
  const settleCheck = (next: Readiness) => {
    isChecking.current = false
    setReadiness(next)
  }
  const [outcome, setOutcome] = useState<SendOutcome | null>(null)
  const refuse = (refusal: SendRefusal) => {
    if (isChecking.current) {
      settleCheck({ state: "notReady", issues: [refusal] })
      return
    }
    setOutcome({ kind: "refused", refusal })
  }
  const fail = () => refuse("generic")

  const chat = useAction(
    sendConversionContactEventAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) => {
        if (!data?.success) {
          refuse(data ? sendRefusalOf(data.refusal) : "generic")
          return
        }
        if (data.kind === "check") {
          settleCheck(
            data.ready
              ? { state: "ready" }
              : {
                  state: "notReady",
                  issues: [
                    ...new Set(
                      data.issues.map(({ code }) => sendRefusalOf(code)),
                    ),
                  ],
                },
          )
          return
        }
        if (data.kind === "test") {
          setOutcome({ kind: "testSent" })
          return
        }
        // A replay reads as what the stored event is now, never as a fresh success.
        if (data.status === "sent") {
          setOutcome({ kind: data.duplicate ? "replayed" : "sent" })
        } else if (data.failureReason) {
          setOutcome({ kind: "didNotGoOut", reason: data.failureReason })
        } else {
          setOutcome({ kind: "queued", eventId: data.eventId })
        }
        invalidate()
      },
      onError: fail,
    },
  )
  const offline = useAction(
    sendConversionEventsAction.bind(null, workspaceId),
    {
      onSuccess: ({ data }) => {
        if (!data?.success) {
          refuse(data ? sendRefusalOf(data.refusal) : "generic")
          return
        }
        const [result] = data.results
        if (data.dryRun) {
          settleCheck(
            data.readiness?.ready
              ? { state: "ready" }
              : {
                  state: "notReady",
                  issues: [
                    ...new Set(
                      (data.readiness?.issues ?? []).map(({ code }) =>
                        sendRefusalOf(code),
                      ),
                    ),
                  ],
                },
          )
          return
        }
        if (!result || result.status === "rejected") {
          refuse(result?.error ? sendRefusalOf(result.error.code) : "generic")
          return
        }
        if (result.status === "alreadySent") {
          setOutcome({ kind: "alreadySent" })
        } else if (result.status === "replayed") {
          setOutcome({ kind: "replayed" })
        } else if (result.testSent === true) {
          setOutcome({ kind: "testSent" })
        } else {
          // An in-store event is stored and sent by the worker: not "sent" yet.
          setOutcome({ kind: "queued", eventId: result.id ?? null })
        }
        invalidate()
      },
      onError: fail,
    },
  )

  const eventId = `ui-${submissionKey}`
  const request = () => ({
    destinationKey: destination.destinationKey,
    events: [toOfflineEvent(draft, eventId)],
  })
  const chatRequest = (input: { dryRun: boolean; testEventCode?: string }) => ({
    ...toChatEvent(draft),
    contactId: draft.contact?.id ?? "",
    expectedDestinationKey: destinationKey,
    idempotencyKey: submissionKey,
    ...input,
  })

  return {
    readiness,
    outcome,
    isPending: chat.isPending || offline.isPending,
    check: () => {
      isChecking.current = true
      setReadiness({ state: "checking" })
      if (draft.kind === "chat") {
        chat.execute(chatRequest({ dryRun: true }))
      } else {
        offline.execute({ ...request(), dryRun: true })
      }
    },
    send: () => {
      isChecking.current = false
      if (draft.kind === "chat") {
        chat.execute(chatRequest({ dryRun: false }))
      } else {
        offline.execute(request())
      }
    },
    /** The same event sent to Meta with a test code; no ChatbotX history. Meta may use it for ad measurement. */
    sendTest: (testEventCode: string) => {
      isChecking.current = false
      if (draft.kind === "chat") {
        chat.execute(chatRequest({ dryRun: false, testEventCode }))
      } else {
        offline.execute({ ...request(), testEventCode })
      }
    },
  }
}
