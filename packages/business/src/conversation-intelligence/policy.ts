import {
  type IntelligenceLease,
  type IntelligenceSource,
  intelligenceAcceptance,
} from "@chatbotx.io/database/partials"
import type { MessageModel } from "@chatbotx.io/database/types"
import { hashSourceText } from "../translation/source-hash"

export const CI_MAX_MESSAGES = 100
const CI_MAX_CHARACTERS = 48_000
export const CI_MAX_ATTEMPTS = 3
export const CI_EPISODE_GAP_MS = 86_400_000
export const CI_LEASE_MS = 150_000
/**
 * Analyses one workspace may run at once: fairness between workspaces (the AI
 * worker's slots are shared), matching the AI Platform's two background slots
 * per owner. A finished analysis hands its slot to the next due episode.
 */
export const CI_MAX_WORKSPACE_LEASES = 2
/** Cache tag of a workspace's computed reports; evicted when staff edit an issue. */
export const intelligenceReportCacheTag = (workspaceId: string) =>
  `conversation-intelligence:reports:${workspaceId}`
/**
 * Automatic analyses one workspace may complete in a rolling 24 hours. Every
 * inbound conversation (an anonymous webchat visitor too) costs a model call,
 * so this bounds what a flood of conversations can spend. Manual requests are
 * not counted: an admin or a token asked for them.
 */
export const CI_DAILY_AUTO_ANALYSES = 2000
export const CI_DAILY_WINDOW_MS = 86_400_000
/** A capped episode is tried again after this long, costing no attempt. */
export const CI_DAILY_LIMIT_RETRY_MS = 3_600_000
/** No credits or no model on the last attempt: try that attempt again after this long. */
export const CI_BLOCKED_MODEL_RETRY_MS = 3_600_000

/**
 * The AI Platform operation of one leased attempt. Unique per lease: a refunded
 * or reset attempt counts the same number again, and a reused id would be
 * refused as a replay.
 */
export const intelligenceOperationId = (
  episodeId: string,
  lease: Pick<IntelligenceLease, "id">,
) => `ci-${episodeId}-${lease.id}`

type SourceMessage = Pick<
  MessageModel,
  | "id"
  | "createdAt"
  | "senderType"
  | "messageType"
  | "type"
  | "text"
  | "deletedAt"
  | "sendError"
>

export function compareSources(a: IntelligenceSource, b: IntelligenceSource) {
  return (
    Date.parse(a.acceptedAt) - Date.parse(b.acceptedAt) ||
    a.id.localeCompare(b.id, "en", { numeric: true })
  )
}

/** Order for the model transcript: message time from the channel, not acceptance time. */
function compareTranscript(a: IntelligenceSource, b: IntelligenceSource) {
  return (
    Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
    a.id.localeCompare(b.id, "en", { numeric: true })
  )
}

/** Eligible sender types and the role the model sees for each. */
export const CI_SENDER_ROLES = {
  contact: "customer",
  user: "agent",
  bot: "bot",
} as const satisfies Partial<Record<SourceMessage["senderType"], string>>

/** An episode is analysed only once the customer has written in it. */
export function hasCustomerSource(sources: Pick<IntelligenceSource, "role">[]) {
  return sources.some((source) => source.role === "customer")
}

export function eligibleMessage(message: SourceMessage): boolean {
  return (
    message.type === "message" &&
    !message.deletedAt &&
    !message.sendError &&
    (message.messageType === "incoming" ||
      message.messageType === "outgoing") &&
    Object.hasOwn(CI_SENDER_ROLES, message.senderType) &&
    !!message.text?.trim()
  )
}

export function acceptanceOf(
  message: MessageModel,
  enabledAt: Date,
  now = new Date(),
) {
  const parsed = intelligenceAcceptance.safeParse(
    message.contentAttributes?._conversationIntelligence,
  )
  if (!parsed.success || parsed.data.origin !== "live") {
    return null
  }
  const accepted = new Date(parsed.data.acceptedAt)
  const sent = parsed.data.sourceSentAt
    ? new Date(parsed.data.sourceSentAt)
    : null
  if (
    accepted < enabledAt ||
    accepted.getTime() > now.getTime() + 60_000 ||
    (sent && (sent < enabledAt || sent.getTime() > now.getTime() + 300_000))
  ) {
    return null
  }
  return parsed.data
}

export async function sourceOf(
  message: SourceMessage,
  acceptedAt: string,
): Promise<IntelligenceSource> {
  return {
    id: message.id,
    createdAt: message.createdAt.toISOString(),
    acceptedAt,
    // Only eligible messages become sources, and eligibility admits only these sender types.
    role: CI_SENDER_ROLES[message.senderType as keyof typeof CI_SENDER_ROLES],
    hash: await hashSourceText(
      JSON.stringify([
        message.text,
        message.senderType,
        message.messageType,
        message.deletedAt,
      ]),
    ),
  }
}

/** Always rebuild from original sources; a generated summary is never evidence. */
export function boundedContext<
  T extends { text: string; source: IntelligenceSource },
>(messages: T[]) {
  const selected: T[] = []
  let characters = 0
  const ordered = [...messages].sort((a, b) =>
    compareTranscript(a.source, b.source),
  )
  for (const message of ordered.reverse()) {
    if (
      characters + message.text.length > CI_MAX_CHARACTERS ||
      selected.length >= CI_MAX_MESSAGES
    ) {
      break
    }
    characters += message.text.length
    selected.unshift(message)
  }
  return selected
}

export function normalizeIntents(intents: string[]) {
  const seen = new Set<string>()
  return intents
    .map((value) => value.trim())
    .filter((value) => {
      const key = value.normalize("NFC").toLocaleLowerCase("en")
      if (!value || seen.has(key)) {
        return false
      }
      seen.add(key)
      return true
    })
}

export { intelligenceDefaultExamples as CI_DEFAULT_INTENTS } from "@chatbotx.io/database/partials"

export function isStaleAnalysis(
  analysis: { sourceRevision: number; settingsVersion: number },
  episode: { sourceRevision: number },
  settingsVersion: number | undefined,
) {
  return (
    analysis.sourceRevision !== episode.sourceRevision ||
    analysis.settingsVersion !== settingsVersion
  )
}
