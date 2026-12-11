import { getTableConfig, PgDialect } from "drizzle-orm/pg-core"
import { describe, expect, test } from "vitest"
import { contactActivityTextReferenceTypes } from "../src/partials/contact-activity"
import { contactActivityTextReferenceModel } from "../src/schema"

const config = getTableConfig(contactActivityTextReferenceModel)

describe("ContactActivityTextReference schema", () => {
  test("the primary key leads with the partition column", () => {
    const [primaryKey] = config.primaryKeys
    expect(primaryKey?.columns.map((column) => column.name)).toEqual([
      "workspaceId",
      "id",
    ])
  })

  test("declares no foreign key (it is partitioned and purged explicitly)", () => {
    expect(config.foreignKeys).toEqual([])
  })

  test("the dedupe key is unique and the prefix index is anchored on the value", () => {
    const byName = new Map(
      config.indexes.map((index) => [index.config.name, index.config]),
    )
    expect(byName.get("ContactActivityTextReference_value_key")?.unique).toBe(
      true,
    )
    expect(
      byName
        .get("ContactActivityTextReference_value_key")
        ?.columns.map((column) => ("name" in column ? column.name : "")),
    ).toEqual(["workspaceId", "referenceType", "value"])
    expect(
      byName
        .get("ContactActivityTextReference_value_prefix_idx")
        ?.columns.map((column) => ("name" in column ? column.name : "")),
    ).toEqual(["workspaceId", "referenceType", "value", "id"])
  })

  test("restricts the reference type to the text reference types", () => {
    const [check] = config.checks
    const { sql } = new PgDialect().sqlToQuery(check?.value as never)
    for (const type of contactActivityTextReferenceTypes.options) {
      expect(sql).toContain(`'${type}'`)
    }
    expect(sql).not.toContain("'ad'")
  })
})
