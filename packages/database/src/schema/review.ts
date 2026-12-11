import { sql } from "drizzle-orm"
import {
  check,
  index,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  type ReviewProvider,
  type ReviewRecommendation,
  reviewProviders,
  reviewRecommendations,
} from "../partials/review"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

export const reviewProvider = pgEnum(
  "reviewProvider",
  reviewProviders.options as [ReviewProvider, ...ReviewProvider[]],
)
export const reviewRecommendation = pgEnum(
  "reviewRecommendation",
  reviewRecommendations.options as [
    ReviewRecommendation,
    ...ReviewRecommendation[],
  ],
)

/**
 * The anchor of a review thread: what `ChannelPost` is for a post thread. One
 * row per (inbox, provider review key). Its conversations and messages are the
 * ordinary comment ones, found by `Conversation.sourceId`; there is no FK to
 * `Conversation` or `Contact`, so a contact deletion leaves the row.
 */
export const reviewModel = pgTable(
  "Review",
  {
    // `createdAt` is when ChatbotX first saw the review (list order).
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    inboxId: bigintAsString()
      .notNull()
      .references(() => inboxModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    provider: reviewProvider().notNull(),
    // Facebook: the webhook's `post_id`.
    providerReviewKey: text().notNull(),
    reviewerExternalId: text(),
    reviewerName: text(),
    // NULL = the provider did not say.
    recommendation: reviewRecommendation(),
    rating: smallint(),
    // NULL on delete, or when the review has no text.
    text: text(),
    // `created_time` of the first applied add only; an edit's time is never
    // stored. NULL = no add was seen.
    providerCreatedAt: timestamp(timestampConfig),
    // Set once, never cleared.
    deletedAt: timestamp(timestampConfig),
  },
  (table) => [
    // Identity; also the leading index of the `inboxId` FK.
    uniqueIndex("Review_inboxId_providerReviewKey_key").on(
      table.inboxId,
      table.providerReviewKey,
    ),
    // The list order, the purge drain and the `workspaceId` FK index.
    index("Review_workspaceId_createdAt_id_idx").on(
      table.workspaceId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    check("Review_rating_check", sql`${table.rating} BETWEEN 1 AND 5`),
  ],
)
