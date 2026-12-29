import { createId } from "@chatbotx.io/utils"
import { and, eq, gte, isNull } from "drizzle-orm"
import { db } from "../../client"
import { adsLeadTestIntentModel } from "../../schema/ads-lead"

type TestIntentRow = typeof adsLeadTestIntentModel.$inferSelect

/** The test leads we asked a network to make, recorded before the request so the lead's webhook can be told from a real one. */
export const adsLeadTestIntentRepository = {
  async record(input: {
    workspaceId: string
    network: string
    formKey: string
    createdByUserId?: string | null
  }): Promise<string> {
    const id = createId()
    await db.insert(adsLeadTestIntentModel).values({
      id,
      workspaceId: input.workspaceId,
      network: input.network,
      formKey: input.formKey,
      createdByUserId: input.createdByUserId ?? null,
    })
    return id
  },

  /** Ties the intent to the id the network answered with. */
  async resolve(input: {
    id: string
    workspaceId: string
    leadgenId: string
  }): Promise<void> {
    await db
      .update(adsLeadTestIntentModel)
      .set({ leadgenId: input.leadgenId, resolvedAt: new Date() })
      .where(
        and(
          eq(adsLeadTestIntentModel.id, input.id),
          eq(adsLeadTestIntentModel.workspaceId, input.workspaceId),
        ),
      )
  },

  async remove(input: { id: string; workspaceId: string }): Promise<void> {
    await db
      .delete(adsLeadTestIntentModel)
      .where(
        and(
          eq(adsLeadTestIntentModel.id, input.id),
          eq(adsLeadTestIntentModel.workspaceId, input.workspaceId),
        ),
      )
  },

  async findByLeadgenId(input: {
    workspaceId: string
    network: string
    leadgenId: string
  }): Promise<TestIntentRow | undefined> {
    const [row] = await db
      .select()
      .from(adsLeadTestIntentModel)
      .where(
        and(
          eq(adsLeadTestIntentModel.workspaceId, input.workspaceId),
          eq(adsLeadTestIntentModel.network, input.network),
          eq(adsLeadTestIntentModel.leadgenId, input.leadgenId),
        ),
      )
    return row
  },

  /** Whether a create for this form is still waiting for the network's answer (started since `since`). */
  async hasUnresolved(input: {
    workspaceId: string
    network: string
    formKey: string
    since: Date
  }): Promise<boolean> {
    const [row] = await db
      .select({ id: adsLeadTestIntentModel.id })
      .from(adsLeadTestIntentModel)
      .where(
        and(
          eq(adsLeadTestIntentModel.workspaceId, input.workspaceId),
          eq(adsLeadTestIntentModel.network, input.network),
          eq(adsLeadTestIntentModel.formKey, input.formKey),
          isNull(adsLeadTestIntentModel.leadgenId),
          gte(adsLeadTestIntentModel.createdAt, input.since),
        ),
      )
      .limit(1)
    return row !== undefined
  },
}
