import { and, type DatabaseClient, db, eq, sql } from "../../client"
import { socialPostModel } from "../../schema"

export type SocialPostAiStudioChange = {
  /** With `removed` holding `guided`: remove it only if its stored `savedAt` is this. */
  guidedSavedAt?: number
  id: string
  /** Most bytes the stored state may take (as the database prints the JSON). */
  maxBytes: number
  /** Keys to remove; each one is a key of the state's schema. */
  removed: string[]
  /** Keys to remove only while their stored value (as text) is the one given. */
  removedIf?: Record<string, string>
  /** Keys to write, already checked against the state's schema. */
  set: Record<string, unknown>
  workspaceId: string
}

export type SocialPostAiStudioOutcome =
  | { aiStudio: unknown; kind: "changed" }
  | { kind: "notDraft" | "notFound" | "tooLarge" }

/**
 * `SocialPost.aiStudio`: what the Posts AI screens keep about a draft. Writing
 * it never bumps `updatedAt`, so it is not an edit of the post: a guided flow
 * that saved the draft and then its own state still sees "unchanged since".
 */
export const socialPostAiStudioRepository = {
  /**
   * Merges `set` into the draft's state and removes `removed`, in ONE
   * statement: two screens writing different keys at once never lose each
   * other's, and nothing is read first. The row is touched only while it is a
   * draft and the result stays within `maxBytes`; otherwise the second query
   * says why. A state left empty is stored as `NULL`.
   */
  async change(
    input: SocialPostAiStudioChange,
    tx: DatabaseClient = db,
  ): Promise<SocialPostAiStudioOutcome> {
    const stored = sql`coalesce(${socialPostModel.aiStudio}, '{}'::jsonb)`
    const removals = input.removed.map((key) => sql` - ${key}::text`)
    const guidedGuard =
      input.guidedSavedAt === undefined
        ? sql``
        : sql` - (CASE WHEN ${socialPostModel.aiStudio} -> 'guided' ->> 'savedAt' = ${String(input.guidedSavedAt)} THEN 'guided' ELSE '' END)`
    const conditionalRemovals = Object.entries(input.removedIf ?? {}).map(
      ([key, expected]) =>
        sql` - (CASE WHEN ${socialPostModel.aiStudio} ->> ${key}::text = ${expected} THEN ${key}::text ELSE '' END)`,
    )
    const merged = sql`((${stored} || ${JSON.stringify(input.set)}::jsonb)${sql.join(removals, sql``)}${sql.join(conditionalRemovals, sql``)}${guidedGuard})`
    const rows = await tx
      .update(socialPostModel)
      // `updatedAt` set to itself: the column's `$onUpdate` would bump it otherwise.
      .set({
        aiStudio: sql`NULLIF(${merged}, '{}'::jsonb)`,
        updatedAt: socialPostModel.updatedAt,
      })
      .where(
        and(
          eq(socialPostModel.id, input.id),
          eq(socialPostModel.workspaceId, input.workspaceId),
          eq(socialPostModel.status, "draft"),
          sql`octet_length((${merged})::text) <= ${input.maxBytes}`,
        ),
      )
      .returning({ aiStudio: socialPostModel.aiStudio })
    const [changed] = rows
    if (changed) {
      return { aiStudio: changed.aiStudio, kind: "changed" }
    }
    const [row] = await tx
      .select({ status: socialPostModel.status })
      .from(socialPostModel)
      .where(
        and(
          eq(socialPostModel.id, input.id),
          eq(socialPostModel.workspaceId, input.workspaceId),
        ),
      )
      .limit(1)
    if (!row) {
      return { kind: "notFound" }
    }
    return { kind: row.status === "draft" ? "tooLarge" : "notDraft" }
  },
}
