import { z } from "zod"
import { EMAIL_THREAD_SOURCE_PREFIX } from "./email"

/**
 * Lives here (not `@chatbotx.io/database`) so a "use client" component (e.g.
 * the broadcast inbox picker) can read the enum without pulling in the
 * database package. `@chatbotx.io/database/partials` re-exports this for
 * existing backend importers. Mirrors the `channelTypes` precedent in
 * `./channel.ts`.
 */
export const inboxStatuses = z.enum(["connected", "disconnected"])
export type InboxStatus = z.infer<typeof inboxStatuses>

/** The longest contact identifier (`id:`, `phone:` or `email:` plus the value) a request may carry. */
export const CONTACT_IDENTIFIER_MAX_LENGTH = 320

/** Every conversation is exactly one of these; derive it with {@link conversationKindOfSource}, never from `sourceId` by hand. */
export const conversationKinds = z.enum(["direct", "comment", "review"])
export type ConversationKind = z.infer<typeof conversationKinds>

export const REVIEW_CONVERSATION_SOURCE_PREFIX = "review:"

/**
 * `REVIEW_CONVERSATION_SOURCE_PREFIX` as the SQL pattern literal of a `LIKE`.
 * The query predicates (`isReviewConversationSql`) and the partial index on
 * `Conversation` read it from here, so the index predicate and the query
 * predicate are the same expression and cannot drift.
 */
export const REVIEW_CONVERSATION_SOURCE_LIKE_LITERAL = `'${REVIEW_CONVERSATION_SOURCE_PREFIX}%'`

/** `null` and `email:` threads are direct, `review:` is a review thread, everything else is a post comment thread. */
export const conversationKindOfSource = (
  sourceId: string | null | undefined,
): ConversationKind => {
  if (sourceId === null || sourceId === undefined) {
    return "direct"
  }
  if (sourceId.startsWith(EMAIL_THREAD_SOURCE_PREFIX)) {
    return "direct"
  }
  if (sourceId.startsWith(REVIEW_CONVERSATION_SOURCE_PREFIX)) {
    return "review"
  }
  return "comment"
}

export const reviewConversationSourceId = (reviewId: string): string =>
  `${REVIEW_CONVERSATION_SOURCE_PREFIX}${reviewId}`

const MAX_BIGINT = "9223372036854775807"
const REVIEW_SOURCE_ID_PATTERN = /^review:([1-9][0-9]{0,18})$/

/** The review id of a `review:<id>` source, or `null` for any other or out-of-range source. Mirrors `reviewIdOfConversationSourceSql`. */
export const reviewIdOfConversationSource = (
  sourceId: string | null | undefined,
): string | null => {
  const id = REVIEW_SOURCE_ID_PATTERN.exec(sourceId ?? "")?.[1]
  if (!id) {
    return null
  }
  const fitsBigint = id.length < 19 || id <= MAX_BIGINT
  return fitsBigint ? id : null
}

/** How long a bot pause lasts when the caller names no duration. */
export const BOT_PAUSE_DEFAULT_DURATION_MS = 24 * 60 * 60 * 1000

/** The longest a bot pause may last (a finite pause); anything longer must be `forever`. */
export const BOT_PAUSE_MAX_DURATION_MS = 365 * 24 * 60 * 60 * 1000

export const botPauseDurationUnits = z.enum([
  "minutes",
  "hours",
  "days",
  "forever",
])
export type BotPauseDurationUnit = z.infer<typeof botPauseDurationUnits>

const BOT_PAUSE_UNIT_MS = {
  minutes: 60 * 1000,
  hours: 60 * 60 * 1000,
  days: 24 * 60 * 60 * 1000,
} as const satisfies Record<Exclude<BotPauseDurationUnit, "forever">, number>

/** Milliseconds a finite duration lasts; `null` for `forever` or a missing amount. */
const botPauseDurationMs = (duration: {
  unit: BotPauseDurationUnit
  amount?: number
}): number | null =>
  duration.unit === "forever" || duration.amount === undefined
    ? null
    : duration.amount * BOT_PAUSE_UNIT_MS[duration.unit]

export const botPauseDurationSchema = z
  .object({
    unit: botPauseDurationUnits.describe(
      "Unit of the pause: minutes, hours or days (give `amount` too), or forever (the bot stays off until someone turns it back on).",
    ),
    amount: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        "How many units to pause for. Required for minutes, hours and days; ignored for forever. The total may not exceed 365 days.",
      ),
  })
  .refine(
    (duration) => duration.unit === "forever" || duration.amount !== undefined,
    { message: "amount is required unless unit is forever" },
  )
  .refine(
    (duration) =>
      (botPauseDurationMs(duration) ?? 0) <= BOT_PAUSE_MAX_DURATION_MS,
    { message: "A pause may last at most 365 days" },
  )
  .describe(
    "How long to pause the bot. Omit it to pause for the default 24 hours.",
  )
export type BotPauseDuration = z.infer<typeof botPauseDurationSchema>

/** When a pause started at `now` ends: `null` = forever, otherwise a Date. */
export const botResumeAtForDuration = (
  duration: BotPauseDuration,
  now: Date,
): Date | null => {
  const ms = botPauseDurationMs(duration)
  return ms === null ? null : new Date(now.getTime() + ms)
}
