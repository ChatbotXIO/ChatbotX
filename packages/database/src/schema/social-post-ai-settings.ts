import { jsonb, pgTable, uniqueIndex } from "drizzle-orm/pg-core"
import { bigintAsString, sharedColumns } from "../partials/shared"
import type { PostAiChoices } from "../partials/social-post-ai-settings"
import { workspaceModel } from "./workspace"

/**
 * The AI a workspace chose for each Posts AI task (write, image, voice,
 * video), one row per workspace like `InboxTranslationSettings`. A task with
 * no key uses the default. No FK to an integration: a choice whose integration
 * was removed is replaced by the default when read (`replaced`).
 *
 * Template decision: NOT copied by templates. It is the workspace's own
 * preference about which connected AI to spend, and an installing workspace
 * has its own integrations, so it needs no Tools card.
 */
export const socialPostAiSettingsModel = pgTable(
  "SocialPostAiSettings",
  {
    ...sharedColumns,
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    // NO `.default()` on purpose (jsonb default trap): the repository writes
    // every key it sets, and merges one task at a time in a single statement.
    choices: jsonb().$type<PostAiChoices>().notNull(),
  },
  (table) => [
    uniqueIndex("SocialPostAiSettings_workspaceId_key").on(table.workspaceId),
  ],
)
