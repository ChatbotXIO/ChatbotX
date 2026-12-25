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

  const scope = {
    sourceId: "source-1",
    workspaceId: "workspace-1",
    conversationId: "conv-1",
    modelKey: "gemini:gemini-embedding-001",
  }

  test("a stale extraction cannot replace the current source", async () => {
    const remove = vi.fn()
    const where = vi.fn((condition: Parameters<PgDialect["sqlToQuery"]>[0]) => {
      expect(dialect.sqlToQuery(condition).params).toEqual(
        expect.arrayContaining([
          "source-1",
          "workspace-1",
          "conv-1",
          "pending",
        ]),
      )
      return { returning: () => Promise.resolve([]) }
    })
    const set = vi.fn(() => ({ where }))
    const tx = { update: () => ({ set }), delete: remove }
    const repository = new ConversationEmbeddingRepository({
      transaction: (fn: (client: unknown) => unknown) => fn(tx),
    } as unknown as DatabaseClient)
    await expect(
      repository.replaceForSource({
        ...scope,
        expectedUpdatedAt: new Date(),
        summary: "content",
        contentHash: "hash",
        metadata: { chunkCount: 1 },
        chunks: [{ id: "e1", chunkIndex: 0, content: "text" }],
      }),
    ).resolves.toEqual([])
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        embeddingModelKey: scope.modelKey,
        status: "processing",
      }),
    )
    expect(remove).not.toHaveBeenCalled()
  })

  test.each([
    { embedding: [0.1] },
    { errorMessage: "failed" },
  ])("guards the model, source and unfinished chunk on completion %o", async (result) => {
    const conditions: unknown[][] = []
    const capture = (condition: Parameters<PgDialect["sqlToQuery"]>[0]) =>
      conditions.push(dialect.sqlToQuery(condition).params)
    const tx = {
      select: () => ({
        from: () => ({
          where: (condition: Parameters<PgDialect["sqlToQuery"]>[0]) => {
            capture(condition)
            return { for: () => Promise.resolve([{ id: "source-1" }]) }
          },
        }),
      }),
      update: () => ({
        set: () => ({
          where: (condition: Parameters<PgDialect["sqlToQuery"]>[0]) => {
            capture(condition)
            return { returning: () => Promise.resolve([]) }
          },
        }),
      }),
    }
    const repository = new ConversationEmbeddingRepository({
      transaction: (fn: (client: unknown) => unknown) => fn(tx),
    } as unknown as DatabaseClient)
    await expect(
      repository.finish({ ...scope, id: "e1" }, result),
    ).resolves.toBe(false)
    expect(conditions[0]).toEqual(
      expect.arrayContaining([...Object.values(scope)]),
    )
    expect(conditions[1]).toEqual(
      expect.arrayContaining([
        "e1",
        "source-1",
        "workspace-1",
        "conv-1",
        "pending",
        "processing",
      ]),
    )
    expect(conditions[1]).not.toContain("success")
    expect(conditions).toHaveLength(2)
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
