import { and, type DatabaseClient, db, eq } from "../../client"
import { conversationIntelligenceReportLayoutModel as layout } from "../../schema"

type LayoutValues = Pick<
  typeof layout.$inferInsert,
  "order" | "hidden" | "colors" | "updatedById"
>

export const intelligenceReportLayoutRepository = {
  get(workspaceId: string, tx: DatabaseClient = db) {
    return tx.query.conversationIntelligenceReportLayoutModel.findFirst({
      where: { workspaceId },
    })
  },
  /**
   * Saves when the stored version is still `expectedVersion` (0: no row yet).
   * Returns the saved row, or undefined when someone saved in between.
   */
  async save(
    workspaceId: string,
    expectedVersion: number,
    values: LayoutValues,
    tx: DatabaseClient = db,
  ) {
    const updatedAt = new Date()
    if (expectedVersion === 0) {
      const [row] = await tx
        .insert(layout)
        .values({ workspaceId, ...values, version: 1, updatedAt })
        .onConflictDoNothing()
        .returning()
      return row
    }
    const [row] = await tx
      .update(layout)
      .set({ ...values, version: expectedVersion + 1, updatedAt })
      .where(
        and(
          eq(layout.workspaceId, workspaceId),
          eq(layout.version, expectedVersion),
        ),
      )
      .returning()
    return row
  },
}
