import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test, vi } from "vitest"
import { triggerRepository } from "../src/repositories/trigger/repository"

const dialect = new PgDialect()
const EMPTY_IN_LIST = /in\s*\(\s*\)/i

describe("triggerRepository.listActiveSendingMetaCapiEvent", () => {
  const wheres: unknown[] = []
  const chain = {
    select: vi.fn(() => chain),
    from: vi.fn(() => chain),
    where: vi.fn((condition: unknown) => {
      wheres.push(condition)
      return chain
    }),
    limit: vi.fn().mockResolvedValue([]),
  }

  test("an event that names no source ids renders valid SQL that matches nothing", async () => {
    await triggerRepository.listActiveSendingMetaCapiEvent(
      {
        workspaceId: "1",
        metaEventName: "Purchase",
        events: [{ type: "tagApplied", sourceIds: [] }],
      },
      chain as never,
    )

    const { sql } = dialect.sqlToQuery(
      wheres[0] as Parameters<PgDialect["sqlToQuery"]>[0],
    )
    expect(sql).not.toMatch(EMPTY_IN_LIST)
  })
})
