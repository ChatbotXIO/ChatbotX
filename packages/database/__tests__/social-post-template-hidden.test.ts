// @vitest-environment node

import { drizzle } from "drizzle-orm/node-postgres"
import { PgDialect } from "drizzle-orm/pg-core"
import { beforeAll, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ captured: [] as unknown[] }))

vi.mock("../src/client", async () => {
  const orm = await import("drizzle-orm")
  const real = drizzle.mock()
  // Capture the SQL the list builds instead of running it.
  const db = new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === "select") {
        return (...args: unknown[]) => {
          const query = Reflect.get(target, prop, receiver).apply(target, args)
          const where = query.from.bind(query)
          query.from = (...from: unknown[]) => {
            const built = where(...from)
            const original = built.where.bind(built)
            built.where = (condition: unknown) => {
              mocks.captured.push(condition)
              return original(condition)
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

const { socialPostRepository } = await import(
  "../src/repositories/social-post/repository"
)

describe("the post list hides an AI series' template in one place", () => {
  beforeAll(async () => {
    mocks.captured.length = 0
    await socialPostRepository
      .list({ filters: {}, limit: 5, workspaceId: "1" })
      .catch(() => undefined)
    await socialPostRepository
      .countByBucket({ filters: {}, workspaceId: "1" })
      .catch(() => undefined)
  })

  test("the list and the counts both carry the NOT EXISTS on the series table", () => {
    const sqls = mocks.captured.map(
      (condition) => new PgDialect().sqlToQuery(condition).sql as string,
    )
    const hiding = sqls.filter(
      (sql) =>
        sql.includes('not (exists (select 1 from "SocialPostRecurrence"') &&
        sql.includes(
          '"SocialPostRecurrence"."socialPostId" = "SocialPost"."id"',
        ) &&
        sql.includes('"SocialPostRecurrence"."mode" = $'),
    )
    expect(hiding).toHaveLength(2)
  })
})
