import { describe, expect, test } from "vitest"
import { type DatabaseClient, db } from "../src/client"
import {
  type ReviewEventAction,
  type ReviewEventFields,
  reviewRepository,
} from "../src/repositories/review/repository"

const WORKSPACE_GUARD_BEFORE_RETURNING =
  /where "Review"\."workspaceId" = \$\d+ returning/

type Rendered = { params: unknown[]; sql: string }
type Buildable = { toSQL: () => Rendered }

/**
 * A client whose query builders are the real ones, but whose awaited result is
 * never sent anywhere: awaiting a builder records its rendered SQL and resolves
 * to no rows.
 */
const recorder = () => {
  const queries: Rendered[] = []
  const wrap = (target: object): object =>
    new Proxy(target, {
      get(object, property) {
        if (property === "then") {
          return (resolve: (rows: unknown[]) => void) => {
            queries.push((object as Buildable).toSQL())
            resolve([])
          }
        }
        const value = Reflect.get(object, property, object)
        return typeof value === "function"
          ? (...args: unknown[]) => {
              const result = value.apply(object, args)
              return typeof result === "object" && result !== null
                ? wrap(result)
                : result
            }
          : value
      },
    })
  return { queries, tx: wrap(db) as DatabaseClient }
}

const identity = { inboxId: "10", providerReviewKey: "p_1", workspaceId: "1" }

const upsert = async (action: ReviewEventAction, fields: ReviewEventFields) => {
  const { queries, tx } = recorder()
  await reviewRepository.upsertFromEvent(
    { ...identity, action, fields, provider: "facebook" },
    tx,
  )
  const sql = queries[0]?.sql ?? ""
  const [insertPart = "", conflictPart = ""] = sql.split(" on conflict ")
  const setPart = conflictPart.split(" do update set ")[1] ?? ""
  return {
    conflictTarget: conflictPart.split(" do update set ")[0],
    insertPart,
    setClause: setPart.split(" where ")[0] ?? "",
    whereClause: setPart.split(" where ")[1]?.split(" returning ")[0] ?? "",
  }
}

describe("reviewRepository.upsertFromEvent SQL", () => {
  test("conflicts on the review identity and only a live review of this workspace is updated", async () => {
    const { conflictTarget, whereClause } = await upsert("edit", { rating: 4 })

    expect(conflictTarget).toBe('("inboxId","providerReviewKey")')
    expect(whereClause).toContain('"Review"."deletedAt" is null')
    expect(whereClause).toContain('"Review"."workspaceId" = $')
  })

  test("an edit sets only the keys the event carried", async () => {
    const { setClause } = await upsert("edit", { rating: 4 })

    expect(setClause).toContain('"rating" = $')
    expect(setClause).toContain('"updatedAt" = now()')
    for (const absent of [
      "text",
      "reviewerName",
      "reviewerExternalId",
      "recommendation",
      "providerCreatedAt",
    ]) {
      expect(setClause).not.toContain(`"${absent}"`)
    }
  })

  test("an explicit null text is set, an absent text is not", async () => {
    const cleared = await upsert("edit", { text: null })
    const absent = await upsert("edit", { rating: 5 })

    expect(cleared.setClause).toContain('"text" = $')
    expect(absent.setClause).not.toContain('"text"')
  })

  test("only an add sets the provider creation time, and keeps the first one", async () => {
    const providerCreatedAt = new Date("2026-12-01T10:00:00Z")

    const add = await upsert("add", { providerCreatedAt })
    const edit = await upsert("edit", { providerCreatedAt })

    expect(add.setClause).toContain(
      '"providerCreatedAt" = COALESCE("Review"."providerCreatedAt", excluded."providerCreatedAt")',
    )
    expect(edit.setClause).not.toContain('"providerCreatedAt"')
  })
})

describe("reviewRepository.markDeleted SQL", () => {
  const render = async () => {
    const { queries, tx } = recorder()
    await reviewRepository.markDeleted(
      { ...identity, provider: "facebook" },
      tx,
    )
    return queries[0]?.sql ?? ""
  }

  test("inserts the row deleted and on conflict clears the text, keeping the first deletion", async () => {
    const sql = await render()

    expect(sql).toContain(
      'on conflict ("inboxId","providerReviewKey") do update',
    )
    expect(sql).toContain('"deletedAt" = COALESCE("Review"."deletedAt", now())')
    expect(sql).toContain('"text" = $')
  })

  test("a repeated removal leaves updatedAt alone and a foreign workspace is not touched", async () => {
    const sql = await render()

    expect(sql).toContain(
      '"updatedAt" = CASE WHEN "Review"."deletedAt" IS NULL THEN now() ELSE "Review"."updatedAt" END',
    )
    expect(sql).toMatch(WORKSPACE_GUARD_BEFORE_RETURNING)
  })
})

describe("reviewRepository.ensureForComment SQL", () => {
  test("never updates an existing row", async () => {
    const { queries, tx } = recorder()

    await reviewRepository.ensureForComment(
      { ...identity, provider: "facebook" },
      tx,
    )

    expect(queries[0]?.sql).toContain(
      'on conflict ("inboxId","providerReviewKey") do nothing',
    )
    expect(queries[0]?.sql).not.toContain("do update")
  })

  test("the follow-up read is scoped to the workspace", async () => {
    const { queries, tx } = recorder()

    await reviewRepository.ensureForComment(
      { ...identity, provider: "facebook" },
      tx,
    )

    expect(queries[1]?.sql).toContain('"Review"."workspaceId" = $')
    expect(queries[1]?.sql).toContain('"Review"."inboxId" = $')
  })
})
