import { type DatabaseClient, db, eq, sql } from "../../client"
import type {
  PostAiChoice,
  PostAiChoices,
  PostAiTask,
} from "../../partials/social-post-ai-settings"
import { socialPostAiSettingsModel } from "../../schema"

const table = socialPostAiSettingsModel

export const socialPostAiSettingsRepository = {
  /** The saved choices (empty when the workspace never chose). */
  async findChoices(
    workspaceId: string,
    tx: DatabaseClient = db,
  ): Promise<PostAiChoices> {
    const [row] = await tx
      .select({ choices: table.choices })
      .from(table)
      .where(eq(table.workspaceId, workspaceId))
      .limit(1)
    return row?.choices ?? {}
  },

  /**
   * Saves one task's choice with ONE statement that merges just that key into
   * the jsonb, so two people changing two tasks at once lose nothing.
   * `onlyIfUnset` writes only while the task has no choice (the browser's old
   * value is uploaded this way: two tabs race and one wins, neither overwrites
   * a saved choice). Returns whether a row was written.
   */
  async saveChoice(
    props: {
      choice: PostAiChoice
      onlyIfUnset?: boolean
      task: PostAiTask
      workspaceId: string
    },
    tx: DatabaseClient = db,
  ): Promise<boolean> {
    const { choice, task, workspaceId } = props
    const value = JSON.stringify(choice)
    const rows = await tx
      .insert(table)
      .values({ choices: { [task]: choice }, workspaceId })
      .onConflictDoUpdate({
        target: table.workspaceId,
        set: {
          choices: sql`${table.choices} || jsonb_build_object(${task}::text, ${value}::jsonb)`,
          updatedAt: sql`CURRENT_TIMESTAMP`,
        },
        ...(props.onlyIfUnset
          ? { setWhere: sql`NOT jsonb_exists(${table.choices}, ${task}::text)` }
          : {}),
      })
      .returning({ id: table.id })
    return rows.length > 0
  },
}
