import { reviewRecommendationFilters } from "@chatbotx.io/database/partials"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { reviewResource } from "./resource"

const REVIEW_LIST_MAX_INBOXES = 50
const REVIEW_LIST_DEFAULT_LIMIT = 20
const REVIEW_LIST_MAX_LIMIT = 100
const REVIEW_REPLY_MAX_LENGTH = 8000

/** A repeated query value in any shape a client sends it: a real array with duplicates dropped, or absent when empty. */
const toDistinctArray = (value: unknown): unknown => {
  if (value === undefined || value === null || value === "") {
    return
  }
  const items = Array.isArray(value) ? value : [value]
  const distinct = Array.from(new Set(items))
  return distinct.length > 0 ? distinct : undefined
}

/** `true` / `false` as a query string or a body boolean. */
const queryBoolean = z.preprocess((value) => {
  if (value === "true") {
    return true
  }
  if (value === "false") {
    return false
  }
  return value
}, z.boolean())

/** An ISO 8601 date-time with `Z` or a UTC offset: a value without one would be read in the server's timezone. */
const instant = z.iso.datetime({ offset: true }).pipe(z.coerce.date())

export const listReviewsRequest = z
  .object({
    inboxIds: z
      .preprocess(
        toDistinctArray,
        z.array(zodBigintIdAsString()).max(REVIEW_LIST_MAX_INBOXES).optional(),
      )
      .describe(
        `Only reviews of these inboxes (up to ${REVIEW_LIST_MAX_INBOXES}). Ids from \`inboxes.list\`.`,
      ),
    recommendation: reviewRecommendationFilters
      .optional()
      .describe(
        "`positive` = recommends, `negative` = does not recommend, `unknown` = the provider did not say.",
      ),
    includeDeleted: queryBoolean
      .default(false)
      .describe(
        "`true` also lists reviews the reviewer removed. Default `false`.",
      ),
    from: instant
      .optional()
      .describe(
        "Only reviews first seen at or after this instant (ISO 8601 with offset).",
      ),
    to: instant
      .optional()
      .describe(
        "Only reviews first seen before this instant (ISO 8601 with offset).",
      ),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(REVIEW_LIST_MAX_LIMIT)
      .default(REVIEW_LIST_DEFAULT_LIMIT)
      .describe(
        `Page size, 1 to ${REVIEW_LIST_MAX_LIMIT}. Default ${REVIEW_LIST_DEFAULT_LIMIT}.`,
      ),
    cursor: z
      .string()
      .optional()
      .describe(
        "`nextCursor` from the previous page; omit for the first page.",
      ),
  })
  .refine(
    (request) =>
      request.from === undefined ||
      request.to === undefined ||
      request.from.getTime() < request.to.getTime(),
    { message: "`from` must be before `to`.", path: ["from"] },
  )

export const listReviewsResponse = z.object({
  data: z.array(reviewResource),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass it as `cursor` for the next page; null on the last page."),
})

export const reviewIdParam = z.object({
  id: zodBigintIdAsString().describe("Review id. Get it from `reviews.list`."),
})

export const replyToReviewRequest = reviewIdParam
  .extend({
    text: z
      .string()
      .min(1)
      .max(REVIEW_REPLY_MAX_LENGTH)
      .optional()
      .describe(
        `The public reply, 1 to ${REVIEW_REPLY_MAX_LENGTH} characters.`,
      ),
    mediaLibraryFileId: zodBigintIdAsString()
      .optional()
      .describe(
        "One image to send with the reply: a media library file id (`mediaLibrary.list`).",
      ),
  })
  .refine(
    (request) =>
      request.text !== undefined || request.mediaLibraryFileId !== undefined,
    {
      message: "Send `text`, `mediaLibraryFileId` or both",
      path: ["text"],
    },
  )
