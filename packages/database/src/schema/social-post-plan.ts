import type { PostIdea } from "@chatbotx.io/utils/post-idea"
import {
  type PostPlanFormat,
  postPlanFormats,
} from "@chatbotx.io/utils/post-plan-format"
import { sql } from "drizzle-orm"
import {
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import {
  type SocialPostPlanItemStatus,
  type SocialPostPlanStatus,
  socialPostPlanItemStatuses,
  socialPostPlanStatuses,
} from "../partials/social-post-plan"
import { userModel } from "./auth-user"
import { socialPostModel } from "./social-post"
import { workspaceModel } from "./workspace"

export const socialPostPlanStatus = pgEnum(
  "socialPostPlanStatus",
  socialPostPlanStatuses.options as [
    SocialPostPlanStatus,
    ...SocialPostPlanStatus[],
  ],
)

export const socialPostPlanItemStatus = pgEnum(
  "socialPostPlanItemStatus",
  socialPostPlanItemStatuses.options as [
    SocialPostPlanItemStatus,
    ...SocialPostPlanItemStatus[],
  ],
)

export const socialPostPlanFormat = pgEnum(
  "socialPostPlanFormat",
  postPlanFormats.options as [PostPlanFormat, ...PostPlanFormat[]],
)

/**
 * A content plan: the posts AI proposes for the next 7 or 30 days, one line
 * per post in `SocialPostPlanItem`. `timezone` is the zone of the lines'
 * `date` and `time` (the first destination's posting schedule zone when the
 * plan was made). Drafts are written from it (status `drafting`) and are only
 * drafts: nothing here schedules or publishes.
 *
 * Template decision: NOT copied by templates. It is AI output for one
 * workspace's pages, not a resource a user builds and shares.
 */
export const socialPostPlanModel = pgTable(
  "SocialPostPlan",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    createdBy: bigintAsString().references(() => userModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    // Ids of publish destinations; no FK (an array), validated in the service.
    destinationIds: text().array().notNull(),
    days: integer().notNull(),
    postsPerWeek: integer().notNull(),
    timezone: text().notNull(),
    /** The language the plan's posts are written in (a BCP-47 code such as `ja`); null: the page's. Carried onto each draft (`aiStudio.language`). */
    language: text(),
    status: socialPostPlanStatus().default("ready").notNull(),
    // While `drafting`: the deadline of the drafting worker's hold, renewed by
    // it. Past it the plan is stalled and the workspace's next `startDrafts`
    // releases it (back to `ready`).
    draftingLeaseExpiresAt: timestamp(timestampConfig),
  },
  (table) => [
    index("SocialPostPlan_workspaceId_createdAt_idx").on(
      table.workspaceId,
      table.createdAt.desc(),
    ),
    index("SocialPostPlan_createdBy_idx")
      .on(table.createdBy)
      .where(sql`${table.createdBy} IS NOT NULL`),
    // One plan being drafted per workspace: a second `startDrafts` loses here.
    uniqueIndex("SocialPostPlan_workspaceId_drafting_key")
      .on(table.workspaceId)
      .where(sql`${table.status} = 'drafting'`),
    check("SocialPostPlan_days_check", sql`${table.days} IN (7, 30)`),
    check(
      "SocialPostPlan_postsPerWeek_check",
      sql`${table.postsPerWeek} BETWEEN 1 AND 7`,
    ),
  ],
)

/**
 * One planned post. `attempt` counts claims and is the fence: a worker writes
 * the line (and its draft) only while `attempt` is still its own claim.
 * `leaseExpiresAt` is the claim's deadline while `status` is `drafting`; the
 * same meaning as on `AiMediaJob`.
 */
export const socialPostPlanItemModel = pgTable(
  "SocialPostPlanItem",
  {
    ...sharedColumns,
    planId: bigintAsString()
      .notNull()
      .references(() => socialPostPlanModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    position: integer().notNull(),
    // Local calendar date `YYYY-MM-DD` and wall-clock `HH:mm` in the plan's zone.
    date: text().notNull(),
    time: text().notNull(),
    format: socialPostPlanFormat().notNull(),
    // No `.default()`: drizzle-kit drops a jsonb default from the SQL.
    idea: jsonb().$type<PostIdea>().notNull(),
    status: socialPostPlanItemStatus().default("planned").notNull(),
    socialPostId: bigintAsString().references(() => socialPostModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    errorCode: text(),
    attempt: integer().notNull().default(0),
    leaseExpiresAt: timestamp(timestampConfig),
  },
  (table) => [
    uniqueIndex("SocialPostPlanItem_planId_position_key").on(
      table.planId,
      table.position,
    ),
    index("SocialPostPlanItem_workspaceId_idx").on(table.workspaceId),
    index("SocialPostPlanItem_socialPostId_idx")
      .on(table.socialPostId)
      .where(sql`${table.socialPostId} IS NOT NULL`),
  ],
)
