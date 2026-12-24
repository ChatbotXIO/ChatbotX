import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test } from "vitest"
import { clickedAdSelectorSchema } from "../src/partials/clicked-ad-selector"
import { buildClickedAdSelectorWhere } from "../src/queries/contact-filter/clicked-ad"
import { contactModel } from "../src/schema"

const base = {
  network: "tiktok",
  adKey: "v2-1",
  from: "2026-12-01T00:00:00Z",
  to: "2026-12-08T00:00:00Z",
}

const render = (selector: Record<string, unknown>) => {
  const where = buildClickedAdSelectorWhere(selector, "1")
  return new PgDialect().sqlToQuery(
    (where.RAW as (table: typeof contactModel) => import("drizzle-orm").SQL)(
      contactModel,
    ),
  )
}

describe("clickedAd selector adKeys", () => {
  test("adKey alone keeps the exact equality", () => {
    const query = render(base)
    expect(query.sql).toContain("= $")
    expect(query.sql).not.toContain("ANY(ARRAY[$")
    expect(query.params).toContain("v2-1")
  })

  test("adKeys match any stored key on the index expression, deduped", () => {
    const query = render({ ...base, adKeys: ["v2-1", "c1", "c2", "c1"] })
    expect(query.sql).toContain("= ANY(ARRAY[$")
    expect(query.sql).toContain("::text[])")
    expect(query.params.filter((p) => p === "c1")).toHaveLength(1)
    expect(query.params).toEqual(expect.arrayContaining(["v2-1", "c1", "c2"]))
  })

  test("adKeys need an adKey, are bounded and non-empty", () => {
    expect(
      clickedAdSelectorSchema.safeParse({ ...base, adKey: null, adKeys: ["a"] })
        .success,
    ).toBe(false)
    expect(
      clickedAdSelectorSchema.safeParse({ ...base, adKeys: [] }).success,
    ).toBe(false)
    expect(
      clickedAdSelectorSchema.safeParse({
        ...base,
        adKeys: Array.from({ length: 101 }, (_, i) => `k${i}`),
      }).success,
    ).toBe(false)
    expect(
      clickedAdSelectorSchema.safeParse({ ...base, adKeys: ["a", "b"] })
        .success,
    ).toBe(true)
  })

  test("a Google adKeys entry must be adGroupId~adId", () => {
    const google = { ...base, network: "google", adKey: "1~2" }
    expect(
      clickedAdSelectorSchema.safeParse({ ...google, adKeys: ["1~2", "3"] })
        .success,
    ).toBe(false)
    expect(
      clickedAdSelectorSchema.safeParse({ ...google, adKeys: ["1~2", "3~4"] })
        .success,
    ).toBe(true)
  })
})
