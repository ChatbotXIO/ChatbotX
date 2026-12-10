import { sql } from "drizzle-orm"
import {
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
  type PageProfileData,
  publishDestinationProfileFactsStatuses,
  publishDestinationProfileStatuses,
} from "../partials/publish-destination-profile"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { publishDestinationModel } from "./publish-destination"
import { workspaceModel } from "./workspace"

export const publishDestinationProfileStatus = pgEnum(
  "publishDestinationProfileStatus",
  publishDestinationProfileStatuses,
)

export const publishDestinationProfileFactsStatus = pgEnum(
  "publishDestinationProfileFactsStatus",
  publishDestinationProfileFactsStatuses,
)

/**
 * What the AI knows about one publish destination (what it sells, its voice,
 * how to reach it, the questions customers ask, the owner's own instructions).
 * One row per destination, created when the profile is first built, like
 * `PublishDestinationSchedule`.
 *
 * Template decision: NOT copied by templates. A profile describes one
 * connected channel or login, which an installing workspace does not have, so
 * it is rebuilt from that workspace's own destination; it needs no Tools card.
 *
 * `version` counts every write. A rebuild and a manual edit can run together,
 * so every write states the version it read (`expectedVersion`) and is one
 * conditional statement; an absent row is version 0.
 */
export const publishDestinationProfileModel = pgTable(
  "PublishDestinationProfile",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    publishDestinationId: bigintAsString()
      .notNull()
      .references(() => publishDestinationModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    data: jsonb().$type<PageProfileData>().notNull(),
    // The owner's own instructions: at most 20, each at most 120 characters
    // (enforced by the repository, a per-element rule a CHECK cannot express).
    instructions: text().array().notNull().default(sql`ARRAY[]::text[]`),
    // `thin`: not enough data (fewer than 3 posts and an empty channel profile).
    status: publishDestinationProfileStatus().notNull(),
    builtAt: timestamp(timestampConfig),
    factsStatus: publishDestinationProfileFactsStatus().notNull(),
    version: integer().notNull().default(1),
  },
  (table) => [
    uniqueIndex("PublishDestinationProfile_destination_key").on(
      table.publishDestinationId,
    ),
    index("PublishDestinationProfile_workspaceId_idx").on(table.workspaceId),
  ],
)
