import { and, eq, inArray, ne, sql } from "drizzle-orm"
import { z } from "zod"
import type { DatabaseClient } from "../../client"
import { aiEmbeddingStatuses } from "../../partials"
import {
  aiConversationEmbeddingModel,
  aiConversationSourceModel,
} from "../../schema"

export type AiConversationEmbeddingModel =
  typeof aiConversationEmbeddingModel.$inferSelect

type SourceScope = {
  sourceId: string
  workspaceId: string
  conversationId: string
  modelKey: string | null
}
const chunk = aiConversationEmbeddingModel
const source = aiConversationSourceModel
function chunksOf(scope: SourceScope) {
  return and(
    eq(chunk.workspaceId, scope.workspaceId),
    eq(chunk.conversationId, scope.conversationId),
    eq(chunk.sourceId, scope.sourceId),
  )
}
function pinnedSource(scope: SourceScope) {
  return and(
    eq(source.id, scope.sourceId),
    eq(source.workspaceId, scope.workspaceId),
    eq(source.conversationId, scope.conversationId),
    sql`${source.embeddingModelKey} IS NOT DISTINCT FROM ${scope.modelKey}::text`,
  )
}

export type EmbeddingChunkInput = {
  chunkIndex: number
  content: string
  id: string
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

  async findPending(id: string) {
    const [row] = await this.client
      .select({
        id: chunk.id,
        sourceId: chunk.sourceId,
        workspaceId: chunk.workspaceId,
        conversationId: chunk.conversationId,
        modelKey: source.embeddingModelKey,
        content: chunk.content,
      })
      .from(chunk)
      .innerJoin(
        source,
        and(
          eq(source.id, chunk.sourceId),
          eq(source.workspaceId, chunk.workspaceId),
          eq(source.conversationId, chunk.conversationId),
        ),
      )
      .where(
        and(
          eq(chunk.id, id),
          inArray(chunk.status, ["pending", "processing"]),
          ne(source.status, "pending"),
        ),
      )
    return row
  }

  async progress(scope: SourceScope) {
    const [row] = await this.client
      .select({
        total: sql<number>`count(*)::int`,
        missing: sql<number>`count(*) filter(where ${chunk.status}<>'success')::int`,
        stale: sql<number>`count(*) filter(where ${chunk.status}<>'success' and ${chunk.updatedAt}<now()-interval '5 minutes')::int`,
      })
      .from(chunk)
      .where(chunksOf(scope))
    return row
  }

  // Serialise recovery and completion on the same parent row. No lock
  // spans a queue operation or an embedding request.
  claimMissing(scope: SourceScope) {
    return this.client.transaction(async (tx) => {
      const [parent] = await tx
        .select({ id: source.id })
        .from(source)
        .where(and(pinnedSource(scope), ne(source.status, "pending")))
        .for("update")
      if (!(parent && scope.modelKey)) {
        return []
      }
      const candidates = await tx
        .select({ id: chunk.id })
        .from(chunk)
        .where(
          and(
            chunksOf(scope),
            ne(chunk.status, "success"),
            sql`${chunk.updatedAt}<now()-interval '5 minutes'`,
          ),
        )
        .orderBy(chunk.chunkIndex)
        .limit(100)
      if (!candidates.length) {
        return []
      }
      await tx
        .update(chunk)
        .set({ status: "pending", errorMessage: null, updatedAt: new Date() })
        .where(
          and(
            chunksOf(scope),
            inArray(
              chunk.id,
              candidates.map((row) => row.id),
            ),
            ne(chunk.status, "success"),
          ),
        )
      await tx
        .update(source)
        .set({ status: "processing", errorMessage: null })
        .where(pinnedSource(scope))
      return candidates
    })
  }

  finish(
    scope: SourceScope & { id: string },
    result: { embedding: number[] } | { errorMessage: string },
  ) {
    return this.client.transaction(async (tx) => {
      const [parent] = await tx
        .select({ id: source.id })
        .from(source)
        .where(and(pinnedSource(scope), ne(source.status, "pending")))
        .for("update")
      if (!parent) {
        return false
      }
      const success = "embedding" in result
      if (success && !scope.modelKey) {
        return false
      }
      const [changed] = await tx
        .update(chunk)
        .set(
          success
            ? {
                embedding: result.embedding,
                status: "success",
                errorMessage: null,
              }
            : { errorMessage: result.errorMessage, status: "error" },
        )
        .where(
          and(
            chunksOf(scope),
            eq(chunk.id, scope.id),
            inArray(chunk.status, ["pending", "processing"]),
          ),
        )
        .returning({ id: chunk.id })
      if (!changed) {
        return false
      }
      const [remaining] = await tx
        .select({
          failed: sql<boolean>`bool_or(${chunk.status}='error')`,
          missing: sql<boolean>`bool_or(${chunk.status}<>'success')`,
        })
        .from(chunk)
        .where(chunksOf(scope))
      const progress = remaining?.missing ? "processing" : "success"
      const failure = scope.modelKey
        ? "Some embeddings failed"
        : "embeddingReindexRequired"
      await tx
        .update(source)
        .set({
          status: remaining?.failed ? "error" : progress,
          errorMessage: remaining?.failed ? failure : null,
        })
        .where(pinnedSource(scope))
      return true
    })
  }

  // The status and timestamp pair fences concurrent extractions. New chunk
  // ids fence any jobs from an earlier model or version of this source.
  replaceForSource(
    params: SourceScope & {
      modelKey: string
      expectedUpdatedAt: Date
      chunks: EmbeddingChunkInput[]
      contentHash: string
      summary: string
      metadata: Record<string, unknown>
    },
  ) {
    if (!params.chunks.length) {
      throw new Error("Empty conversation source")
    }
    return this.client.transaction(async (tx) => {
      const [updated] = await tx
        .update(source)
        .set({
          embeddingModelKey: params.modelKey,
          status: "processing",
          errorMessage: null,
          contentHash: params.contentHash,
          summary: params.summary,
          metadata: params.metadata,
        })
        .where(
          and(
            eq(source.id, params.sourceId),
            eq(source.workspaceId, params.workspaceId),
            eq(source.conversationId, params.conversationId),
            eq(source.status, "pending"),
            sql`date_trunc('milliseconds',${source.updatedAt})=${params.expectedUpdatedAt.toISOString()}::timestamptz`,
          ),
        )
        .returning({ id: source.id })
      if (!updated) {
        return []
      }
      await tx.delete(chunk).where(chunksOf(params))
      return tx
        .insert(chunk)
        .values(
          params.chunks.map((item) => ({
            id: item.id,
            sourceId: params.sourceId,
            workspaceId: params.workspaceId,
            conversationId: params.conversationId,
            chunkIndex: item.chunkIndex,
            content: item.content,
            status: aiEmbeddingStatuses.enum.pending,
          })),
        )
        .returning({ id: chunk.id })
    })
  }
}
