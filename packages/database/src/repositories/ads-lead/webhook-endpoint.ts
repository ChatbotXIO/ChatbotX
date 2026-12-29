import { createId } from "@chatbotx.io/utils"
import { and, eq } from "drizzle-orm"
import { db, sql } from "../../client"
import { adsLeadWebhookEndpointModel } from "../../schema/ads-lead"

export type AdsLeadWebhookEndpointRow =
  typeof adsLeadWebhookEndpointModel.$inferSelect

/** Reads and writes of the public lead intake addresses. Hashes never leave the business layer's use of them. */
export const adsLeadWebhookEndpointRepository = {
  async listByWorkspace(
    workspaceId: string,
  ): Promise<AdsLeadWebhookEndpointRow[]> {
    return await db
      .select()
      .from(adsLeadWebhookEndpointModel)
      .where(eq(adsLeadWebhookEndpointModel.workspaceId, workspaceId))
      .orderBy(adsLeadWebhookEndpointModel.createdAt)
  },

  async findInWorkspace(input: {
    workspaceId: string
    id: string
  }): Promise<AdsLeadWebhookEndpointRow | undefined> {
    const [row] = await db
      .select()
      .from(adsLeadWebhookEndpointModel)
      .where(
        and(
          eq(adsLeadWebhookEndpointModel.id, input.id),
          eq(adsLeadWebhookEndpointModel.workspaceId, input.workspaceId),
        ),
      )
    return row
  },

  async findByPublicId(
    publicId: string,
  ): Promise<AdsLeadWebhookEndpointRow | undefined> {
    const [row] = await db
      .select()
      .from(adsLeadWebhookEndpointModel)
      .where(eq(adsLeadWebhookEndpointModel.publicId, publicId))
    return row
  },

  /** Inserts the endpoint; `undefined` when the workspace already has one for this account. */
  async insert(input: {
    workspaceId: string
    network: string
    adAccountId: string
    publicId: string
    keyHash: string
    keyHint: string
  }): Promise<AdsLeadWebhookEndpointRow | undefined> {
    const [row] = await db
      .insert(adsLeadWebhookEndpointModel)
      .values({ id: createId(), ...input })
      .onConflictDoNothing()
      .returning()
    return row
  },

  /**
   * Replaces the key. The old key joins `previousKeys` (each key keeps its own expiry, so a
   * second rotation does not cut the first key's grace short); keys past their time are dropped.
   */
  async rotateKey(input: {
    workspaceId: string
    id: string
    keyHash: string
    keyHint: string
    previousKeyUntil: Date
  }): Promise<AdsLeadWebhookEndpointRow | undefined> {
    const result = await db.execute<{ id: string }>(sql`
      UPDATE "AdsLeadWebhookEndpoint" AS endpoint
      SET "previousKeys" = COALESCE((
            SELECT jsonb_agg(kept.entry)
            FROM (
              SELECT entry FROM jsonb_array_elements(endpoint."previousKeys") AS entry
              WHERE (entry->>'until')::timestamptz > now()
              UNION ALL
              SELECT jsonb_build_object('hash', endpoint."keyHash", 'until', ${input.previousKeyUntil.toISOString()}::text)
            ) AS kept
          ), '[]'::jsonb),
          "keyHash" = ${input.keyHash}, "keyHint" = ${input.keyHint}, "updatedAt" = now()
      WHERE endpoint."id" = ${input.id}::bigint AND endpoint."workspaceId" = ${input.workspaceId}::bigint
      RETURNING endpoint."id"::text AS "id"
    `)
    return result.rows[0]
      ? await adsLeadWebhookEndpointRepository.findInWorkspace(input)
      : undefined
  },

  async delete(input: { workspaceId: string; id: string }): Promise<boolean> {
    const rows = await db
      .delete(adsLeadWebhookEndpointModel)
      .where(
        and(
          eq(adsLeadWebhookEndpointModel.id, input.id),
          eq(adsLeadWebhookEndpointModel.workspaceId, input.workspaceId),
        ),
      )
      .returning({ id: adsLeadWebhookEndpointModel.id })
    return rows.length > 0
  },

  /** Stamps the time of an authenticated delivery (and of a test one). Best effort, never fails a delivery. */
  async markReceived(input: { id: string; isTest: boolean }): Promise<void> {
    await db
      .update(adsLeadWebhookEndpointModel)
      .set({
        lastReceivedAt: sql`now()`,
        ...(input.isTest ? { lastTestReceivedAt: sql`now()` } : {}),
      })
      .where(eq(adsLeadWebhookEndpointModel.id, input.id))
  },
}
