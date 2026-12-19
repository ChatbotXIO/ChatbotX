import { and, eq, sql } from "drizzle-orm"
import { z } from "zod"
import type { DatabaseClient } from "../../client"
import { aiEmbeddingStatuses } from "../../partials"
import {
  aiConversationEmbeddingModel,
  aiConversationSourceModel,
} from "../../schema"

export type AiConversationEmbeddingModel =
  typeof aiConversationEmbeddingModel.$inferSelect

export type EmbeddingChunkInput = {
  chunkIndex: number
  content: string
  conversationId: string
  id: string
  sourceId: string
  workspaceId: string
}

export type VectorSearchRow = {
  chunkIndex: number | null
  content: string
  similarity: number | null
}

const nullableNumberSchema = z.preprocess((value) => {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value === "string") {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}, z.number().finite().nullable())

const vectorSearchRowSchema = z.object({
  chunkIndex: z.preprocess((value) => {
    if (typeof value === "number") {
      return Number.isInteger(value) ? value : null
    }
    if (typeof value === "string") {
      const parsed = Number(value)
      return Number.isInteger(parsed) ? parsed : null
    }
    return null
  }, z.number().int().nullable()),
  content: z.string(),
  similarity: nullableNumberSchema,
})

export class ConversationEmbeddingRepository {
  private readonly client: DatabaseClient

  constructor(client: DatabaseClient) {
    this.client = client
  }

  findManyBySource(params: {
    limit: number
    sourceId: string
    workspaceId: string
  }): Promise<AiConversationEmbeddingModel[]> {
    return this.client.query.aiConversationEmbeddingModel.findMany({
      where: {
        sourceId: params.sourceId,
        workspaceId: params.workspaceId,
        status: aiEmbeddingStatuses.enum.success,
      },
      orderBy: { chunkIndex: "asc" },
      limit: params.limit,
    })
  }

  /**
   * Nearest chunks of one source. Empty when the source was embedded with
   * another model than the query's (`modelKey`); a NULL key (embedded before
   * the column existed) is read as before.
   */
  async vectorSearch(params: {
    queryVector: string
    sourceId: string
    topK: number
    workspaceId: string
    modelKey: string
  }): Promise<VectorSearchRow[]> {
    const result = await this.client.execute<Record<string, unknown>>(sql`
      SELECT
        "id",
        "chunkIndex",
        "content",
        1 - ("embedding" <=> ${params.queryVector}::vector) as similarity
      FROM "AIConversationEmbedding"
      WHERE "sourceId" = ${params.sourceId}
        AND "workspaceId" = ${params.workspaceId}
        AND EXISTS (
          SELECT 1 FROM "AIConversationSource"
          WHERE "AIConversationSource"."id" = ${params.sourceId}
            AND "AIConversationSource"."workspaceId" = ${params.workspaceId}
            AND ("AIConversationSource"."embeddingModelKey" = ${params.modelKey}
              OR "AIConversationSource"."embeddingModelKey" IS NULL)
        )
        AND "status" = ${aiEmbeddingStatuses.enum.success}::"aiConversationEmbeddingStatus"
        AND "embedding" IS NOT NULL
      ORDER BY "embedding" <=> ${params.queryVector}::vector
      LIMIT ${params.topK}
    `)

    const rows: VectorSearchRow[] = []
    for (const row of result.rows) {
      const parsed = vectorSearchRowSchema.safeParse(row)
      if (!parsed.success) {
        continue
      }
      const content = parsed.data.content.trim()
      if (!content) {
        continue
      }
      rows.push({
        chunkIndex: parsed.data.chunkIndex,
        content,
        similarity: parsed.data.similarity,
      })
    }
    return rows
  }

  /**
   * Stores a chunk's vector, only while its source is still pinned to the
   * model that produced it (`modelKey`). `false` = not written (the source
   * moved to another model while the job ran, or the chunk is gone).
   */
  async saveEmbedding(params: {
    id: string
    workspaceId: string
    embedding: number[]
    modelKey: string
  }): Promise<boolean> {
    const updated = await this.client
      .update(aiConversationEmbeddingModel)
      .set({
        embedding: params.embedding,
        status: aiEmbeddingStatuses.enum.success,
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(aiConversationEmbeddingModel.id, params.id),
          eq(aiConversationEmbeddingModel.workspaceId, params.workspaceId),
          sql`EXISTS (
            SELECT 1 FROM "AIConversationSource"
            WHERE "AIConversationSource"."id" = ${aiConversationEmbeddingModel.sourceId}
              AND "AIConversationSource"."workspaceId" = ${params.workspaceId}
              AND "AIConversationSource"."embeddingModelKey" = ${params.modelKey}
          )`,
        ),
      )
      .returning({ id: aiConversationEmbeddingModel.id })
    return updated.length > 0
  }

  /** Marks one chunk of the workspace `error` with `errorMessage`. */
  async markEmbeddingFailed(params: {
    id: string
    workspaceId: string
    errorMessage: string
  }): Promise<void> {
    await this.client
      .update(aiConversationEmbeddingModel)
      .set({
        status: aiEmbeddingStatuses.enum.error,
        errorMessage: params.errorMessage,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(aiConversationEmbeddingModel.id, params.id),
          eq(aiConversationEmbeddingModel.workspaceId, params.workspaceId),
        ),
      )
  }

  /**
   * Replaces every chunk of a source with `chunks` (all `pending`) and pins
   * the source to the model that will embed them (`modelKey`; `null` = no
   * embedding provider now, so no vector can be stored until it is processed
   * again).
   */
  replaceForSource(params: {
    chunks: EmbeddingChunkInput[]
    sourceId: string
    workspaceId: string
    modelKey: string | null
  }): Promise<Array<{ id: string }>> {
    return this.client.transaction(async (tx) => {
      await tx
        .update(aiConversationSourceModel)
        .set({ embeddingModelKey: params.modelKey })
        .where(
          and(
            eq(aiConversationSourceModel.id, params.sourceId),
            eq(aiConversationSourceModel.workspaceId, params.workspaceId),
          ),
        )

      await tx
        .delete(aiConversationEmbeddingModel)
        .where(
          and(
            eq(aiConversationEmbeddingModel.sourceId, params.sourceId),
            eq(aiConversationEmbeddingModel.workspaceId, params.workspaceId),
          ),
        )

      if (params.chunks.length === 0) {
        return []
      }

      return tx
        .insert(aiConversationEmbeddingModel)
        .values(
          params.chunks.map((chunk) => ({
            id: chunk.id,
            sourceId: chunk.sourceId,
            workspaceId: chunk.workspaceId,
            conversationId: chunk.conversationId,
            chunkIndex: chunk.chunkIndex,
            content: chunk.content,
            status: aiEmbeddingStatuses.enum.pending,
          })),
        )
        .returning({ id: aiConversationEmbeddingModel.id })
    })
  }
}
