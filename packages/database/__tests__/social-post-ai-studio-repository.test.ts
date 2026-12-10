// @vitest-environment node

import { drizzle } from "drizzle-orm/node-postgres"
import { PgDialect } from "drizzle-orm/pg-core"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ captured: [] as unknown[] }))

// The list's conditions are captured as the list builds them, not run.
vi.mock("../src/client", async () => {
  const orm = await import("drizzle-orm")
  const real = drizzle.mock()
  const db = new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === "select") {
        return (...args: unknown[]) => {
          const query = Reflect.get(target, prop, receiver).apply(target, args)
          const from = query.from.bind(query)
          query.from = (...tables: unknown[]) => {
            const built = from(...tables)
            const where = built.where.bind(built)
            built.where = (condition: unknown) => {
              mocks.captured.push(condition)
              return where(condition)
            }
            return built
          }
          return query
        }
      }
      return Reflect.get(target, prop, receiver)
    },
  })
  return { ...orm, db }
})

const { socialPostAiStudioRepository } = await import(
  "../src/repositories/social-post/ai-studio"
)
const { socialPostRepository } = await import(
  "../src/repositories/social-post/repository"
)
const { socialPostSchedulingRepository } = await import(
  "../src/repositories/social-post/scheduling"
)
const { socialPostPublishRepository } = await import(
  "../src/repositories/social-post/publishing"
)

type Query = { params: unknown[]; sql: string }

/** A transaction on a client that records each statement instead of running it. */
const recordingTx = () => {
  const statements: Query[] = []
  const client = {
    query: (
      query: string | { text: string; values?: unknown[] },
      values?: unknown[],
    ) => {
      statements.push(
        typeof query === "string"
          ? { params: values ?? [], sql: query }
          : { params: query.values ?? values ?? [], sql: query.text },
      )
      return Promise.resolve({ fields: [], rows: [{ id: "1" }] })
    },
  }
  return { statements, tx: drizzle({ client: client as never }) as never }
}

beforeEach(() => {
  mocks.captured.length = 0
})

describe("the AI studio state of a post", () => {
  test("is merged in one statement, only on a draft of the workspace, without touching updatedAt", async () => {
    const { statements, tx } = recordingTx()

    await socialPostAiStudioRepository.change(
      {
        id: "5",
        maxBytes: 100,
        removed: ["aiFilled"],
        set: { prompt: "cà phê" },
        workspaceId: "1",
      },
      tx,
    )

    const [update] = statements
    expect(update?.sql).toContain('"updatedAt" = "SocialPost"."updatedAt"')
    expect(update?.sql).toContain("NULLIF(")
    expect(update?.sql).toContain("|| $")
    expect(update?.sql).toContain('"SocialPost"."status" = $')
    expect(update?.sql).toContain("octet_length(")
    expect(update?.params).toEqual(
      expect.arrayContaining([
        JSON.stringify({ prompt: "cà phê" }),
        "aiFilled",
        "5",
        "1",
        "draft",
        100,
      ]),
    )
  })

  test("a conditional guided removal compares the stored savedAt", async () => {
    const { statements, tx } = recordingTx()

    await socialPostAiStudioRepository.change(
      {
        guidedSavedAt: 42,
        id: "5",
        maxBytes: 100,
        removed: [],
        set: {},
        workspaceId: "1",
      },
      tx,
    )

    expect(statements[0]?.sql).toContain("'savedAt' = $")
    expect(statements[0]?.params).toContain("42")
  })

  test("a conditional job removal compares the stored id", async () => {
    const { statements, tx } = recordingTx()

    await socialPostAiStudioRepository.change(
      {
        id: "5",
        maxBytes: 100,
        removed: [],
        removedIf: { mediaJobId: "77" },
        set: {},
        workspaceId: "1",
      },
      tx,
    )

    expect(statements[0]?.sql).toContain("->> $")
    expect(statements[0]?.params).toEqual(
      expect.arrayContaining(["mediaJobId", "77"]),
    )
  })

  test("a post edit drops the guided flow's copy of the text", async () => {
    const { statements, tx } = recordingTx()

    await socialPostRepository.updateEditable(
      { id: "5", text: "new", workspaceId: "1" },
      tx,
    )

    expect(statements[0]?.sql).toContain(`- 'guided'`)
  })

  test.each([
    ["scheduled", true],
    ["draft", false],
  ] as const)("a schedule operation leaving the post %s clears it: %s", async (status, clears) => {
    const { statements, tx } = recordingTx()

    await socialPostSchedulingRepository.setPostScheduleStatus(
      { id: "5", status, workspaceId: "1" },
      tx,
    )

    expect(statements[0]?.sql.includes('"aiStudio" = $')).toBe(clears)
  })

  test("publishing clears it", async () => {
    const { statements, tx } = recordingTx()

    await socialPostPublishRepository.setPostStatus(
      { completedAt: null, id: "5", status: "publishing", workspaceId: "1" },
      tx,
    )

    expect(statements[0]?.sql).toContain('"aiStudio" = $3')
    expect(statements[0]?.params[2]).toBeNull()
  })

  test("the In progress list is the drafts whose state holds a guided flow", async () => {
    await socialPostRepository
      .list({ filters: { aiStudio: "guided" }, limit: 3, workspaceId: "1" })
      .catch(() => undefined)

    const where = new PgDialect().sqlToQuery(mocks.captured.at(-1) as never)
    expect(where.sql).toContain(
      `("SocialPost"."aiStudio" -> 'guided') IS NOT NULL`,
    )
    expect(where.sql).toContain('"SocialPost"."status" = $')
    expect(where.params).toContain("draft")
  })
})
