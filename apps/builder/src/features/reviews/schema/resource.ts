import {
  reviewProviders,
  reviewRecommendations,
} from "@chatbotx.io/database/partials"
import { z } from "zod"

/** A review of a page, with the reviewer and the conversations it opened. */
export const reviewResource = z.object({
  id: z
    .string()
    .describe("Review id. Pass it to `reviews.get` or `reviews.reply`."),
  provider: reviewProviders.describe("Where the review was written."),
  inboxId: z.string().describe("Inbox (page) the review belongs to."),
  inboxConnected: z
    .boolean()
    .describe("False when that inbox is disconnected: replies are refused."),
  recommendation: reviewRecommendations
    .nullable()
    .describe(
      "`positive` (recommends) or `negative` (does not recommend); null when the provider did not say.",
    ),
  rating: z
    .number()
    .int()
    .nullable()
    .describe("1 to 5 when the provider sent a rating, else null."),
  text: z
    .string()
    .nullable()
    .describe(
      "The review text; null when it has none or the reviewer removed it.",
    ),
  reviewer: z.object({
    name: z.string().nullable(),
    contactId: z
      .string()
      .nullable()
      .describe(
        "The reviewer's contact, null while they have no contact or you cannot see their conversation.",
      ),
  }),
  conversationId: z
    .string()
    .nullable()
    .describe(
      "The reviewer's own review conversation (read it with `conversations.get`); null when there is none yet.",
    ),
  conversationCount: z
    .number()
    .int()
    .describe(
      "How many review conversations exist for this review you may see: the reviewer's and one per person who commented under it.",
    ),
  detailsReceived: z
    .boolean()
    .describe(
      "False when only comments under the review were seen: the review's own text, rating and reviewer are unknown, and there is no review message to reply to.",
    ),
  deletedAt: z.coerce
    .date()
    .nullable()
    .describe("When the reviewer removed the review."),
  createdAt: z.coerce
    .date()
    .describe("When the review was first seen here (list order)."),
  providerCreatedAt: z.coerce
    .date()
    .nullable()
    .describe(
      "When the review was written, when the first event seen was its creation; null otherwise.",
    ),
  updatedAt: z.coerce.date(),
})
export type ReviewResource = z.infer<typeof reviewResource>
