// @vitest-environment node

/**
 * What a user may type into the page and parameter picker, against real
 * PostgreSQL through `contactActivityTextReferenceService.list`: the scheme is
 * optional, the case of scheme and host does not matter, spaces around the
 * text are dropped, a parameter name is case-insensitive, and a path stays
 * exact. Skipped unless `DATABASE_URL` points at a reachable database; run it
 * with `pnpm --filter @chatbotx.io/business exec dotenv -e ../../.env --
 * vitest run __tests__/integration/contact-activity-text-reference-search-db.test.ts`.
 * Every row is written under a workspace minted here and removed afterwards.
 */

import { db, sql } from "@chatbotx.io/database/client"
import { createId } from "@chatbotx.io/utils"
import { afterEach, describe, expect, test } from "vitest"
import { contactActivityTextReferenceService } from "../../src/contact-activity/text-reference"

const databaseUrl = (() => {
  const url = process.env.DATABASE_URL
  try {
    return url && new URL(url).port !== "1" ? url : null
  } catch {
    return null
  }
})()

type ReferenceType = "webPage" | "webParam"

describe.skipIf(!databaseUrl)("website source search", () => {
  const workspaceIds: string[] = []

  const seed = async (referenceType: ReferenceType, values: string[]) => {
    const workspaceId = createId()
    workspaceIds.push(workspaceId)
    for (const value of values) {
      await db.execute(sql`
        INSERT INTO "ContactActivityTextReference" ("id", "workspaceId", "referenceType", "value")
        VALUES (${createId()}::bigint, ${workspaceId}::bigint, ${referenceType}::"contactActivityReferenceType", ${value})
      `)
    }
    return workspaceId
  }

  const search = async (
    workspaceId: string,
    referenceType: ReferenceType,
    text: string,
  ) =>
    (
      await contactActivityTextReferenceService.list({
        limit: 50,
        referenceType,
        search: text,
        workspaceId,
      })
    ).map((row) => row.value)

  afterEach(async () => {
    for (const workspaceId of workspaceIds.splice(0)) {
      await db.execute(
        sql`DELETE FROM "ContactActivityTextReference" WHERE "workspaceId" = ${workspaceId}::bigint`,
      )
    }
  })

  const pages = [
    "https://shop.example.com/Pricing",
    "https://shop.example.com/pricing/pro",
    "http://legacy.example.com/pricing",
    "https://other.test/",
  ]

  test.each([
    [
      "the scheme left out",
      "shop.example.com/Pri",
      ["https://shop.example.com/Pricing"],
    ],
    [
      "the scheme left out, on a host with another scheme",
      "legacy.example.com",
      ["http://legacy.example.com/pricing"],
    ],
    [
      "an upper-case scheme and host",
      "HTTPS://Shop.Example.COM/Pricing",
      ["https://shop.example.com/Pricing"],
    ],
    [
      "spaces around the text",
      "  https://shop.example.com/pricing/ ",
      ["https://shop.example.com/pricing/pro"],
    ],
    ["a path in the wrong case", "https://shop.example.com/PRICING", []],
    [
      "a scheme still being typed",
      "http",
      [
        "https://shop.example.com/Pricing",
        "https://shop.example.com/pricing/pro",
        "http://legacy.example.com/pricing",
        "https://other.test/",
      ],
    ],
    [
      "text longer than any stored page",
      `shop.example.com/${"a".repeat(400)}`,
      [],
    ],
  ])("a page search with %s", async (_name, text, expected) => {
    const workspaceId = await seed("webPage", pages)

    expect(await search(workspaceId, "webPage", text)).toEqual(expected)
  })

  test("a blank search lists everything", async () => {
    const workspaceId = await seed("webPage", pages)

    expect(await search(workspaceId, "webPage", "   ")).toEqual(pages)
  })

  test("a parameter search lower-cases the name and keeps the value exact", async () => {
    const workspaceId = await seed("webParam", [
      "utm_source=News",
      "utm_source=news",
      "utm_medium=email",
    ])

    expect(await search(workspaceId, "webParam", "UTM_Source=New")).toEqual([
      "utm_source=News",
    ])
    expect(await search(workspaceId, "webParam", "utm_")).toEqual([
      "utm_source=News",
      "utm_source=news",
      "utm_medium=email",
    ])
  })
})
