import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test, vi } from "vitest"
import type { DatabaseClient } from "../src/client"
import { ConversationEmbeddingRepository } from "../src/repositories/ai-conversation-embedding/repository"

const dialect = new PgDialect()

describe("ConversationEmbeddingRepository workspace scoping", () => {
  test("vector search filters by workspace as well as source", async () => {
    let captured: ReturnType<PgDialect["sqlToQuery"]> | undefined
    const execute = vi.fn((query) => {
      captured = dialect.sqlToQuery(query)
      return Promise.resolve({ rows: [] })
    })
    const repository = new ConversationEmbeddingRepository({
      execute,
    } as unknown as DatabaseClient)

    await repository.vectorSearch({
      sourceId: "source-1",
      workspaceId: "workspace-1",
      queryVector: "[0.1]",
      topK: 3,
      modelKey: "openai:text-embedding-ada-002",
    })

    expect(captured?.sql).toContain('"sourceId" = $')
    expect(captured?.sql).toContain('"workspaceId" = $')
    // A source of another model is skipped; NULL (before the key) is read.
    expect(captured?.sql).toContain('"embeddingModelKey" = $')
    expect(captured?.sql).toContain('"embeddingModelKey" IS NULL')
    expect(captured?.params).toEqual(
      expect.arrayContaining([
        "source-1",
        "workspace-1",
        "openai:text-embedding-ada-002",
      ]),
    )
  })

  test("replacing a source's chunks pins the source to the embedding model", async () => {
    const updates: Array<{ set: unknown; params: unknown[] }> = []
    const tx = {
      update: () => ({
        set: (set: unknown) => ({
          where: (condition: Parameters<PgDialect["sqlToQuery"]>[0]) => {
            updates.push({ set, params: dialect.sqlToQuery(condition).params })
            return Promise.resolve()
          },
        }),
      }),
      delete: () => ({ where: () => Promise.resolve() }),
    }
    const repository = new ConversationEmbeddingRepository({
      transaction: (fn: (client: unknown) => unknown) => fn(tx),
    } as unknown as DatabaseClient)

    await expect(
      repository.replaceForSource({
        sourceId: "source-1",
        workspaceId: "workspace-1",
        modelKey: "gemini:gemini-embedding-001",
        chunks: [],
      }),
    ).resolves.toEqual([])

    expect(updates).toEqual([
      {
        set: { embeddingModelKey: "gemini:gemini-embedding-001" },
        params: expect.arrayContaining(["source-1", "workspace-1"]),
      },
    ])
  })

  test("stores a chunk vector only while its source is pinned to the model used", async () => {
    let captured: ReturnType<PgDialect["sqlToQuery"]> | undefined
    const repository = new ConversationEmbeddingRepository({
      update: () => ({
        set: () => ({
          where: (condition: Parameters<PgDialect["sqlToQuery"]>[0]) => {
            captured = dialect.sqlToQuery(condition)
            return { returning: () => Promise.resolve([{ id: "e1" }]) }
          },
        }),
      }),
    } as unknown as DatabaseClient)

    await expect(
      repository.saveEmbedding({
        id: "e1",
        workspaceId: "workspace-1",
        embedding: [0.1],
        modelKey: "openai:text-embedding-ada-002",
      }),
    ).resolves.toBe(true)
    expect(captured?.sql).toContain(
      '"AIConversationSource"."embeddingModelKey" = $',
    )
    expect(captured?.params).toEqual(
      expect.arrayContaining([
        "e1",
        "workspace-1",
        "openai:text-embedding-ada-002",
      ]),
    )
  })

  test("marking a chunk failed is scoped to its workspace", async () => {
    let captured: ReturnType<PgDialect["sqlToQuery"]> | undefined
    let written: unknown
    const repository = new ConversationEmbeddingRepository({
      update: () => ({
        set: (set: unknown) => {
          written = set
          return {
            where: (condition: Parameters<PgDialect["sqlToQuery"]>[0]) => {
              captured = dialect.sqlToQuery(condition)
              return Promise.resolve()
            },
          }
        },
      }),
    } as unknown as DatabaseClient)

    await repository.markEmbeddingFailed({
      id: "e1",
      workspaceId: "workspace-1",
      errorMessage: "Embedding model changed while embedding",
    })

    expect(written).toEqual(
      expect.objectContaining({
        status: "error",
        errorMessage: "Embedding model changed while embedding",
      }),
    )
    expect(captured?.params).toEqual(
      expect.arrayContaining(["e1", "workspace-1"]),
    )
  })

  test("listing chunks by source filters by workspace", async () => {
    const findMany = vi.fn().mockResolvedValue([])
    const repository = new ConversationEmbeddingRepository({
      query: { aiConversationEmbeddingModel: { findMany } },
    } as unknown as DatabaseClient)

    await repository.findManyBySource({
      sourceId: "source-1",
      workspaceId: "workspace-1",
      limit: 5,
    })

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          sourceId: "source-1",
          workspaceId: "workspace-1",
        }),
      }),
    )
  })
})
