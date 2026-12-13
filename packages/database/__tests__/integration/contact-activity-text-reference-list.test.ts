// @vitest-environment node

/**
 * Real-SQL checks for listing the text dictionary (the pages and campaign
 * parameters picker): type and workspace scoping, the id keyset, the anchored
 * prefix search with the user's LIKE wildcards escaped, and the plan the
 * listing runs on. Runs only against an explicitly configured local database
 * after the approved migrations have been applied. Every row is written under
 * workspace ids minted here and removed afterwards.
 */

import { createId } from "@chatbotx.io/utils"
import { Client } from "pg"
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest"
import { contactActivityTextReferenceRepository } from "../../src/repositories/contact-activity/text-reference"
import { realDatabaseUrl } from "./database-url"

const databaseUrl = realDatabaseUrl()

const TABLE = "ContactActivityTextReference"
/** The most rows a workspace's dictionary holds. */
const WORKSPACE_ROW_CAP = 5000
const PARAM_ROWS = 1000

type ReferenceType = "webPage" | "webParam"

describe.skipIf(!databaseUrl)("contact activity text reference listing", () => {
  let client: Client
  const workspaceIds: string[] = []

  const newWorkspaceId = () => {
    const id = createId()
    workspaceIds.push(id)
    return id
  }

  const insertMany = async (
    workspaceId: string,
    referenceType: ReferenceType,
    values: string[],
  ) => {
    const ids = values.map(() => createId())
    await client.query(
      `INSERT INTO "${TABLE}" ("id", "workspaceId", "referenceType", "value")
       SELECT * FROM unnest($1::bigint[], $2::bigint[], $3::"contactActivityReferenceType"[], $4::text[])`,
      [
        ids,
        values.map(() => workspaceId),
        values.map(() => referenceType),
        values,
      ],
    )
    return ids
  }

  const list = (
    workspaceId: string,
    input: {
      afterId?: string
      limit?: number
      referenceType?: ReferenceType
      prefixes?: string[]
    } = {},
  ) =>
    contactActivityTextReferenceRepository.list({
      limit: 100,
      referenceType: "webPage",
      workspaceId,
      ...input,
    })

  const values = async (...args: Parameters<typeof list>) =>
    (await list(...args)).map((row) => row.value)

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl as string })
    await client.connect()
  })

  afterEach(async () => {
    await client.query(`DELETE FROM "${TABLE}" WHERE "workspaceId" = ANY($1)`, [
      workspaceIds.splice(0),
    ])
  })

  afterAll(async () => {
    await client?.end()
  })

  test("lists only the workspace's values of the requested type, by id", async () => {
    const workspaceId = newWorkspaceId()
    const otherWorkspaceId = newWorkspaceId()
    await insertMany(workspaceId, "webPage", [
      "https://a.test/1",
      "https://a.test/2",
    ])
    await insertMany(workspaceId, "webParam", ["utm_source=news"])
    await insertMany(otherWorkspaceId, "webPage", ["https://other.test/"])

    expect(await list(workspaceId)).toEqual([
      expect.objectContaining({
        referenceType: "webPage",
        value: "https://a.test/1",
      }),
      expect.objectContaining({
        referenceType: "webPage",
        value: "https://a.test/2",
      }),
    ])
    expect(await values(workspaceId, { referenceType: "webParam" })).toEqual([
      "utm_source=news",
    ])
    expect(await list(newWorkspaceId())).toEqual([])
  })

  test("a keyset walk visits every value once, in id order", async () => {
    const workspaceId = newWorkspaceId()
    const expected = Array.from(
      { length: 7 },
      (_, index) => `https://a.test/${index}`,
    )
    const ids = await insertMany(workspaceId, "webPage", expected)

    const seen: { id: string; value: string }[] = []
    let afterId: string | undefined
    for (let pages = 0; pages < 10; pages += 1) {
      const page = await list(workspaceId, { afterId, limit: 3 })
      seen.push(...page)
      if (page.length < 3) {
        break
      }
      afterId = page.at(-1)?.id
    }

    expect(seen.map((row) => row.value)).toEqual(expected)
    expect(seen.map((row) => row.id)).toEqual(ids)
  })

  test("a prefix is anchored and exact: a middle match, another scheme or another case is not a match", async () => {
    const workspaceId = newWorkspaceId()
    await insertMany(workspaceId, "webPage", [
      "https://shop.test/pricing",
      "https://shop.test/pricing/pro",
      "https://shop.test/blog/pricing",
      "https://shop.test/Pricing",
      "http://shop.test/pricing",
    ])

    expect(
      await values(workspaceId, { prefixes: ["https://shop.test/pricing"] }),
    ).toEqual(["https://shop.test/pricing", "https://shop.test/pricing/pro"])
    expect(await values(workspaceId, { prefixes: ["shop.test"] })).toEqual([])
  })

  test("several prefixes match any of them, each value once", async () => {
    const workspaceId = newWorkspaceId()
    await insertMany(workspaceId, "webPage", [
      "https://shop.test/a",
      "http://shop.test/a",
      "http://other.test/a",
    ])

    expect(
      await values(workspaceId, {
        prefixes: ["https://shop.test/", "http://shop.test/"],
      }),
    ).toEqual(["https://shop.test/a", "http://shop.test/a"])
  })

  test("an empty list of prefixes is not a filter that matches everything by accident", async () => {
    const workspaceId = newWorkspaceId()
    await insertMany(workspaceId, "webPage", ["https://a.test/"])

    expect(await values(workspaceId, { prefixes: [] })).toEqual([])
  })

  test("a search resumes from a cursor within its own matches", async () => {
    const workspaceId = newWorkspaceId()
    await insertMany(workspaceId, "webPage", [
      "https://a.test/x1",
      "https://a.test/y1",
      "https://a.test/x2",
      "https://a.test/x3",
    ])
    const prefixes = ["https://a.test/x"]
    const first = await list(workspaceId, { limit: 2, prefixes })

    expect(first.map((row) => row.value)).toEqual([
      "https://a.test/x1",
      "https://a.test/x2",
    ])
    expect(
      await values(workspaceId, { afterId: first.at(-1)?.id, prefixes }),
    ).toEqual(["https://a.test/x3"])
  })

  test.each([
    ["%", ["%100", "%"]],
    ["_", ["_x"]],
    ["a\\", ["a\\b"]],
    ["a%b", ["a%b"]],
    ["a_c", ["a_c"]],
    ["\\", ["\\n", "\\"]],
  ])("the characters of the prefix %j match only themselves", async (prefix, expected) => {
    const workspaceId = newWorkspaceId()
    await insertMany(workspaceId, "webParam", [
      "%100",
      "%",
      "_x",
      "a\\b",
      "a%b",
      "axb",
      "a_c",
      "abc",
      "\\n",
      "\\",
      "plain",
    ])

    expect(
      (
        await values(workspaceId, {
          referenceType: "webParam",
          prefixes: [prefix],
        })
      ).sort(),
    ).toEqual([...expected].sort())
  })

  describe("plans on a workspace at its cap", () => {
    const explain = async (
      workspaceId: string,
      { search, afterId }: { search?: string; afterId?: string },
    ) => {
      const params: unknown[] = [workspaceId, "webPage"]
      const conditions = ['"workspaceId" = $1', '"referenceType" = $2']
      if (afterId) {
        params.push(afterId)
        conditions.push(`"id" > $${params.length}`)
      }
      if (search) {
        params.push(`${search.replace(/[\\%_]/g, "\\$&")}%`)
        conditions.push(`"value" LIKE $${params.length}`)
      }
      params.push(51)
      const result = await client.query<{ "QUERY PLAN": unknown[] }>(
        `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
         SELECT "id", "referenceType", "value" FROM "${TABLE}"
          WHERE ${conditions.join(" AND ")} ORDER BY "id" ASC LIMIT $${params.length}`,
        params,
      )
      return result.rows[0]?.["QUERY PLAN"] ?? []
    }

    const collect = (node: unknown, key: string): string[] => {
      if (Array.isArray(node)) {
        return node.flatMap((item) => collect(item, key))
      }
      if (!node || typeof node !== "object") {
        return []
      }
      return Object.entries(node).flatMap(([name, value]) =>
        name === key && typeof value === "string"
          ? [value]
          : collect(value, key),
      )
    }

    /** What the plan's indexes are, by definition: a partition names its own index copy. */
    const indexDefinitions = async (plan: unknown[]) =>
      (
        await client.query<{ indexdef: string }>(
          "SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = ANY($1)",
          [collect(plan, "Index Name")],
        )
      ).rows.map((row) => row.indexdef)

    const partitionsTouched = (plan: unknown[]) =>
      new Set(collect(plan, "Relation Name")).size

    const seedCappedWorkspace = async () => {
      const workspaceId = newWorkspaceId()
      await insertMany(
        workspaceId,
        "webPage",
        Array.from(
          { length: WORKSPACE_ROW_CAP - PARAM_ROWS },
          (_, index) => `https://shop.test/page/${index}`,
        ),
      )
      await insertMany(
        workspaceId,
        "webParam",
        Array.from(
          { length: PARAM_ROWS },
          (_, index) => `utm_campaign=c${index}`,
        ),
      )
      await client.query(`ANALYZE "${TABLE}"`)
      return workspaceId
    }

    test("a listing without a search walks the (workspace, type, id) index in one partition", async () => {
      const workspaceId = await seedCappedWorkspace()
      const plan = await explain(workspaceId, {})

      expect(await indexDefinitions(plan)).toEqual([
        expect.stringContaining('("workspaceId", "referenceType", id)'),
      ])
      expect(collect(plan, "Node Type")).not.toContain("Seq Scan")
      expect(partitionsTouched(plan)).toBe(1)
    })

    test("a search is served by the text_pattern_ops prefix index in one partition", async () => {
      const workspaceId = await seedCappedWorkspace()
      const plan = await explain(workspaceId, {
        search: "https://shop.test/page/12",
      })

      expect(await indexDefinitions(plan)).toEqual([
        expect.stringContaining(
          '("workspaceId", "referenceType", value text_pattern_ops, id)',
        ),
      ])
      expect(collect(plan, "Node Type")).not.toContain("Seq Scan")
      expect(partitionsTouched(plan)).toBe(1)
    })
  })
})
