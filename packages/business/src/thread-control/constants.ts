import type {
  ThreadControlEvent,
  ThreadControlRole,
} from "@chatbotx.io/database/partials"

/**
 * Events that prove another responder shares the number (or that an explicit
 * handover happened). They mark the inbox as multi-responder; `serviceSent` is
 * our own send, and a context-less `inboundReceived` is what a single-partner
 * number produces, so neither does (an inbound WITH context does, see
 * `isRoutingTraffic`).
 */
const ROUTING_TRAFFIC_EVENTS: Record<ThreadControlEvent, boolean> = {
  inboundReceived: false,
  standbyReceived: true,
  controlPassed: true,
  controlTaken: true,
  taken: true,
  released: true,
  passed: true,
  serviceSent: false,
  serviceRejected: true,
}

export const isRoutingTraffic = (
  event: ThreadControlEvent,
  hasContext: boolean,
): boolean => ROUTING_TRAFFIC_EVENTS[event] || hasContext

/**
 * Plain-text fallback of the timeline divider (search, previews, exports); the
 * builder localizes from `contentAttributes`. Brand-neutral on purpose: a
 * white-label tenant must never see the platform's name in stored text.
 */
export const THREAD_CONTROL_ACTIVITY_TEXT: Record<ThreadControlEvent, string> =
  {
    inboundReceived: "This app is now handling this conversation",
    standbyReceived: "Another app is now handling this conversation",
    controlPassed: "Conversation handed to this app",
    controlTaken: "Another app took over this conversation",
    taken: "This app took over this conversation",
    released: "Conversation released",
    passed: "Conversation passed to another app",
    serviceSent: "This app is now handling this conversation",
    serviceRejected:
      "Message not sent: another app is handling this conversation",
  }

/** English name of a routing role in the plain-text pass divider. */
const THREAD_CONTROL_ROLE_TEXT: Record<ThreadControlRole, string> = {
  ai_agent: "Meta AI",
  ctwa: "Click-to-WhatsApp ads",
  customer_service: "Customer service",
  escalation: "the escalation partner",
  marketing: "Marketing",
  utility: "Utility",
}

/**
 * The plain-text divider of `event`. `ownerRole` is the role the thread moved
 * to: for a pass it is the target, so the text names who got the conversation
 * (the same rule for every channel, matching the localized divider); without
 * one it stays neutral.
 */
export const resolveThreadControlActivityText = (
  event: ThreadControlEvent,
  ownerRole: ThreadControlRole | null = null,
): string =>
  event === "passed" && ownerRole
    ? `Conversation passed to ${THREAD_CONTROL_ROLE_TEXT[ownerRole]}`
    : THREAD_CONTROL_ACTIVITY_TEXT[event]

/**
 * Plain-text divider of an AUTOMATIC take-back, neutral on purpose: it must read
 * the same whether the agent was switched off or its reply never showed up, and
 * never names the cause.
 */
export const THREAD_CONTROL_RECOVERY_ACTIVITY_TEXT = "Bot took over this chat"

export const THREAD_CONTROL_ACTIVITY_TYPE = "threadControl"
export const THREAD_CONTROL_CONTEXT_TYPE = "threadControlContext"
export const THREAD_CONTROL_SOURCE_ID_PREFIX = "thread-control"
export const THREAD_CONTROL_CONTEXT_SOURCE_ID_PREFIX = "thread-control-context"

/**
 * `contentAttributes` marker on a message stored from a standby delivery. The
 * owner delivery of the same message promotes it (once, atomically) and runs the
 * owner-side work then.
 */
export const THREAD_CONTROL_DELIVERY_KEY = "threadControlDelivery"
export const THREAD_CONTROL_STANDBY_DELIVERY = "standby"
/**
 * One-shot guard of that promotion. The standby marker stays on the row (it
 * records how the message first arrived); this key, claimed atomically, is
 * what makes a promoted row impossible to promote twice.
 */
export const THREAD_CONTROL_PROMOTED_KEY = "threadControlPromoted"
