import { socialPostLedgerOutcomes } from "@chatbotx.io/database/partials"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import {
  AI_SERIES_PAGE_DEFAULT,
  AI_SERIES_PAGE_MAX,
  AI_SERIES_TOPIC_MAX_LENGTH,
  aiSeriesScheduleSchema,
} from "@chatbotx.io/utils/ai-series-schedule"
import { postLanguageCode } from "@chatbotx.io/utils/post-language"
import { z } from "zod"

const MAX_DESTINATIONS = 20
const MAX_KEY_LENGTH = 200

const seriesId = zodBigintIdAsString().describe(
  "The id of the series, from `socialPosts.createAiSeries` or `socialPosts.listAiSeries`.",
)

export const aiSeriesIdRequest = z.strictObject({ id: seriesId })

const topicField = z
  .string()
  .trim()
  .min(1, "Fix: send a topic of 1 to 300 characters")
  .max(
    AI_SERIES_TOPIC_MAX_LENGTH,
    `Fix: shorten the topic to ${AI_SERIES_TOPIC_MAX_LENGTH} characters or fewer`,
  )
  .describe(
    "What the posts are about, in the seller's words, up to 300 characters. Example: `weekly coffee tips`.",
  )

const scheduleField = aiSeriesScheduleSchema.describe(
  'When a post is prepared: `{"kind":"daily","time":"09:00"}`, `{"kind":"weekdays","weekdays":[1,3,5],"time":"09:00"}` (0 = Sunday) or `{"kind":"dates","dates":["2026-12-24"],"time":"09:00"}` (1 to 60 distinct dates, none twice). `time` is `HH:mm` in the series time zone. There is no monthly kind: list the dates instead.',
)

const destinationsField = z
  .array(z.string().trim().min(1).max(100))
  .min(1, "Fix: send at least one destination, or omit `destinations`")
  .max(MAX_DESTINATIONS)
  .describe(
    "Destination ids (`publishDestinations.list`), page names or a channel name such as `instagram` (every ready destination of it).",
  )

const timezoneField = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .describe(
    "IANA time zone of `schedule.time`, for example `Asia/Ho_Chi_Minh`. Omit to use the workspace's.",
  )

const languageField = postLanguageCode.describe(
  "The language the posts are written in, a BCP-47 code such as `ja` or `pt-BR`, for a series aimed at another country than its page (`getPageProfile` `languages` lists the ones the page uses). Each run's draft carries it.",
)

export const createAiSeriesRequest = z.strictObject({
  destinations: destinationsField
    .optional()
    .describe(
      "Where the posts go. Omit it and the destinations of the latest post that are still ready are used, else every ready destination. Each entry is an id, a page name or a channel name.",
    ),
  idempotencyKey: z
    .string()
    .trim()
    .min(1)
    .max(MAX_KEY_LENGTH)
    .optional()
    .describe(
      "Optional. Sending the same key again returns the series made the first time instead of making another.",
    ),
  language: languageField
    .optional()
    .describe(
      "Optional. The language the posts are written in, a BCP-47 code such as `ja` or `pt-BR`, for a series aimed at another country than its page (`getPageProfile` `languages` lists the ones the page uses). Omit it for the page's language. Each run's draft carries it.",
    ),
  schedule: scheduleField,
  timezone: timezoneField.optional(),
  topic: topicField,
})

export const updateAiSeriesFields = aiSeriesIdRequest.extend({
  destinations: destinationsField
    .optional()
    .describe("The complete new set of destinations. Omit to keep them."),
  language: languageField
    .nullable()
    .optional()
    .describe(
      "The new language of the posts, a BCP-47 code such as `ja`; `null` goes back to the page's language. Omit to keep it.",
    ),
  schedule: scheduleField
    .optional()
    .describe("The new schedule. Omit to keep it."),
  topic: topicField.optional().describe("The new topic. Omit to keep it."),
})

/** An update must name something to change: an empty one is refused, not written. */
export const checkAiSeriesUpdateNamesAChange = (
  request: z.output<typeof updateAiSeriesFields>,
  context: z.RefinementCtx,
): void => {
  if (
    request.topic === undefined &&
    request.schedule === undefined &&
    request.destinations === undefined &&
    request.language === undefined
  ) {
    context.addIssue({
      code: "custom",
      message: "Fix: send topic, schedule, destinations or language",
    })
  }
}

export const updateAiSeriesRequest = updateAiSeriesFields.superRefine(
  checkAiSeriesUpdateNamesAChange,
)

export const listAiSeriesRequest = z.strictObject({
  cursor: zodBigintIdAsString()
    .optional()
    .describe("`nextCursor` from an earlier response."),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(AI_SERIES_PAGE_MAX)
    .default(AI_SERIES_PAGE_DEFAULT)
    .describe(
      `How many series to return (1-${AI_SERIES_PAGE_MAX}, default ${AI_SERIES_PAGE_DEFAULT}).`,
    ),
})

export const listAiSeriesRunsRequest = aiSeriesIdRequest.extend({
  cursor: z
    .object({
      id: zodBigintIdAsString(),
      occurrenceAt: z.iso.datetime({ offset: true }),
    })
    .optional()
    .describe("`nextCursor` from an earlier response."),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(30)
    .describe("How many runs to return (1-100, default 30)."),
})

export const aiSeriesResource = z.object({
  destinationIds: z.array(z.string()),
  id: z.string(),
  language: z
    .string()
    .nullable()
    .describe(
      "The language the posts are written in (a BCP-47 code), or null for the page's.",
    ),
  nextRunAt: z
    .date()
    .nullable()
    .describe("The slot of the next post to prepare; null once over."),
  prepareLeadHours: z
    .number()
    .int()
    .describe("A post is prepared this many hours before its slot."),
  schedule: aiSeriesScheduleSchema,
  socialPostId: z
    .string()
    .describe(
      "The hidden template post that holds the destinations. It cannot be edited, deleted or published; use the series procedures.",
    ),
  state: z.enum(["active", "paused", "ended"]),
  timezone: z.string(),
  topic: z.string(),
  upcoming: z
    .array(z.date())
    .describe("The next few slots; empty while paused or ended."),
})

export const createAiSeriesResource = z.object({
  id: z.string(),
  nextRuns: z
    .array(z.iso.datetime({ offset: true }))
    .describe("The next 3 slots (ISO 8601), so you can check the schedule."),
})

export const listAiSeriesResource = z.object({
  items: z.array(aiSeriesResource),
  nextCursor: zodBigintIdAsString().optional(),
})

export const listAiSeriesRunsResource = z.object({
  items: z.array(
    z.object({
      errorCode: z
        .string()
        .nullable()
        .describe("Why a `prepareFailed` run failed."),
      id: z.string(),
      needsMedia: z
        .boolean()
        .describe(
          "The prepared post has no picture: a person must choose one.",
        ),
      outcome: socialPostLedgerOutcomes.describe(
        "`prepared`: a post waits for a person to approve it. `approved`, `rejected` or `expired`: the person decided, or the slot passed. `prepareFailed`: the AI could not write it (`errorCode`). `missed`: the slot passed before the post could be prepared.",
      ),
      slot: z.date(),
      socialPostId: z.string().nullable(),
    }),
  ),
  nextCursor: z
    .object({ id: z.string(), occurrenceAt: z.iso.datetime({ offset: true }) })
    .optional(),
})
