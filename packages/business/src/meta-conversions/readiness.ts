import type { AlreadySent } from "../conversions/order-occurrence"
import type { CapiConnection } from "./connection-state"
import {
  type MetaConversionsErrorBody,
  metaConversionsErrorBody,
  orderEventAlreadySentMessage,
} from "./errors"

/** Whether a conversation's inbox can send a signal at all. */
export const metaCapiSupportStates = [
  "supported",
  "unsupportedChannel",
  "unsupportedLogin",
] as const
export type MetaCapiSupportState = (typeof metaCapiSupportStates)[number]

/** One reason a send would not go out; `index` names the event of a batch. */
export type ReadinessIssue = MetaConversionsErrorBody & { index?: number }

/** What a "check before sending" (`dryRun`) reports; the same for every kind of send. */
export type ReadinessResult = {
  ready: boolean
  issues: ReadinessIssue[]
}

const resultOf = (issues: ReadinessIssue[]): ReadinessResult => ({
  ready: issues.length === 0,
  issues,
})

type ConversationReadinessInput = {
  state: { support: MetaCapiSupportState; connection: CapiConnection }
  /** The contact has the click-to-WhatsApp click the channel needs, or the channel needs none. */
  hasRequiredClickId: boolean
  /** `oncePerOrder`: the event of the order this signal names is already held (by whom, as which event). */
  orderAlreadySent?: AlreadySent
  /** The event's time is in the future or older than Meta takes. */
  eventTimeError?: MetaConversionsErrorBody
}

type OfflineReadinessInput = {
  /** Events the validation refused, with the reason each carries. */
  rejections: { index: number; error: MetaConversionsErrorBody }[]
}

/**
 * Readiness per kind of send, one result shape. `conversation` is a signal about
 * a contact's chat; `offline` is an in-store / offline batch.
 */
export const readinessStrategies = {
  conversation: ({
    state,
    hasRequiredClickId,
    orderAlreadySent,
    eventTimeError,
  }: ConversationReadinessInput) => {
    const issues: ReadinessIssue[] = []
    if (state.support !== "supported") {
      issues.push(metaConversionsErrorBody("channelUnsupported"))
    } else if (state.connection !== "connected") {
      issues.push(metaConversionsErrorBody("destinationNotConnected"))
    } else if (!hasRequiredClickId) {
      issues.push(metaConversionsErrorBody("clickIdMissing"))
    }
    if (eventTimeError) {
      issues.push(eventTimeError)
    }
    if (orderAlreadySent) {
      issues.push(
        metaConversionsErrorBody(
          "orderEventAlreadySent",
          orderEventAlreadySentMessage(orderAlreadySent),
        ),
      )
    }
    return resultOf(issues)
  },
  // The destination is connected by the time an offline batch is checked (it is
  // resolved first and refused otherwise), so only the events can be at fault.
  offline: ({ rejections }: OfflineReadinessInput) =>
    resultOf(rejections.map(({ index, error }) => ({ ...error, index }))),
} as const
