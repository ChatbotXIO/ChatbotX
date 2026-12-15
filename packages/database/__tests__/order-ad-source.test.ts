import { PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test } from "vitest"
import { orderAdSourceWhere } from "../src/queries/order-ad-source"
import { orderModel } from "../src/schema"

const dialect = new PgDialect()
const render = (sources: Parameters<typeof orderAdSourceWhere>[1]) =>
  dialect.sqlToQuery(orderAdSourceWhere(orderModel, sources))

describe("orderAdSourceWhere", () => {
  test("one provider: an ad touch of that provider before the order", () => {
    const { sql, params } = render(["tiktok"])
    expect(sql).toContain('EXISTS (SELECT 1 FROM "ContactReferralEvent"')
    expect(sql).toContain(
      '"ContactReferralEvent"."workspaceId" = "Order"."workspaceId"',
    )
    expect(sql).toContain(
      '"ContactReferralEvent"."contactId" = "Order"."contactId"',
    )
    expect(sql).toContain(
      '"ContactReferralEvent"."occurredAt" <= "Order"."createdAt"',
    )
    expect(sql).toContain('"ContactReferralEvent"."type" = \'ad\'')
    expect(sql).toContain('"ContactReferralEvent"."provider" = $1')
    expect(params).toEqual(["tiktok"])
  })

  test("none: no ad touch of any provider before the order", () => {
    const { sql, params } = render(["none"])
    expect(sql.startsWith("(NOT EXISTS (")).toBe(true)
    expect(sql).not.toContain('"provider"')
    expect(params).toEqual([])
  })

  test("several sources are OR-ed and duplicates collapse", () => {
    const { sql, params } = render(["meta", "google", "meta", "none"])
    expect(sql.split(" OR ")).toHaveLength(3)
    expect(params).toEqual(["meta", "google"])
  })
})
