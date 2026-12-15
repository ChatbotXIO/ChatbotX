import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { contactFilterFields } from "../src/partials/contact"
import {
  CONTACT_ACTIVITY_ALLOWED_PAIRS,
  CONTACT_ACTIVITY_FILTERS,
  type ContactActivityFilterConfig,
  type ContactActivityReference,
  contactActivityReferenceTypes,
  contactActivityTypes,
  isAllowedContactActivity,
  isContactActivityFilterField,
  NO_REFERENCE_ID,
  parseContactActivityReferences,
  UNSCOPED_PARENT_REFERENCE_ID,
} from "../src/partials/contact-activity"

const DRIZZLE_DIR = join(import.meta.dirname, "../drizzle")
const MIGRATION_FOLDER_PATTERN = /^\d/
const ACTIVITY_ENUM_PATTERN = /contactActivity(Reference)?Type/

const readMigrationsSql = (): string[] =>
  readdirSync(DRIZZLE_DIR)
    .filter((name) => MIGRATION_FOLDER_PATTERN.test(name))
    .sort()
    .map((name) =>
      readFileSync(join(DRIZZLE_DIR, name, "migration.sql"), "utf8"),
    )

/** The newest statement that defines the pair CHECK (a migration may replace it). */
const readLatestPairCheck = (): string | undefined =>
  readMigrationsSql()
    .flatMap((sql) => sql.split("\n"))
    .filter(
      (line) =>
        line.includes("ContactActivity_allowed_pair_check") &&
        line.includes("CHECK"),
    )
    .at(-1)

/** The enums are created once and extended by later `ADD VALUE` migrations. */
const readActivityEnumMigrations = (): string =>
  readMigrationsSql()
    .filter((sql) => ACTIVITY_ENUM_PATTERN.test(sql))
    .join("\n")

describe("contact activity registry", () => {
  test("every filter field is a real contact filter field", () => {
    for (const field of Object.keys(CONTACT_ACTIVITY_FILTERS)) {
      expect(contactFilterFields.safeParse(field).success).toBe(true)
    }
  })

  test("uses only declared activity and reference types", () => {
    for (const config of Object.values(CONTACT_ACTIVITY_FILTERS)) {
      expect(contactActivityTypes.options).toContain(config.activityType)
      expect(contactActivityReferenceTypes.options).toContain(
        config.referenceType,
      )
    }
  })

  test("every declared activity and reference type is used by a filter", () => {
    const configs = Object.values(CONTACT_ACTIVITY_FILTERS)
    for (const type of contactActivityTypes.options) {
      expect(configs.some((config) => config.activityType === type)).toBe(true)
    }
    for (const type of contactActivityReferenceTypes.options) {
      expect(configs.some((config) => config.referenceType === type)).toBe(true)
    }
  })

  test("only a parent-scoped reference carries a flowId:nodeId format", () => {
    for (const config of Object.values(CONTACT_ACTIVITY_FILTERS)) {
      expect(config.parentScoped).toBe(config.valueFormat === "flowId:nodeId")
    }
  })

  test("guards unknown field names", () => {
    expect(isContactActivityFilterField("executedFlow")).toBe(true)
    expect(isContactActivityFilterField("toString")).toBe(false)
    expect(isContactActivityFilterField("tags")).toBe(false)
  })

  test("sentinels cannot collide with real ids", () => {
    expect(UNSCOPED_PARENT_REFERENCE_ID).toBe("0")
    expect(NO_REFERENCE_ID).toBe("-1")
  })

  test("validates activity writes against the allowed pairs", () => {
    expect(
      isAllowedContactActivity({
        activityType: "flowNodeExecuted",
        parentReferenceId: "7",
        referenceType: "flowNode",
      }),
    ).toBe(true)
    expect(
      isAllowedContactActivity({
        activityType: "flowNodeExecuted",
        parentReferenceId: UNSCOPED_PARENT_REFERENCE_ID,
        referenceType: "flowNode",
      }),
    ).toBe(false)
    expect(
      isAllowedContactActivity({
        activityType: "flowExecuted",
        parentReferenceId: "7",
        referenceType: "flow",
      }),
    ).toBe(false)
    expect(
      isAllowedContactActivity({
        activityType: "flowExecuted",
        parentReferenceId: UNSCOPED_PARENT_REFERENCE_ID,
        referenceType: "emailTopic",
      }),
    ).toBe(false)
  })

  test("accepts each new source pair only unscoped, and not across pairs", () => {
    const unscoped = {
      parentReferenceId: UNSCOPED_PARENT_REFERENCE_ID,
    } as const
    expect(
      isAllowedContactActivity({
        ...unscoped,
        activityType: "originatedFrom",
        referenceType: "webParam",
      }),
    ).toBe(true)
    expect(
      isAllowedContactActivity({
        activityType: "originatedFrom",
        parentReferenceId: "7",
        referenceType: "webParam",
      }),
    ).toBe(false)
    expect(
      isAllowedContactActivity({
        ...unscoped,
        activityType: "privateReplyReceived",
        referenceType: "webPage",
      }),
    ).toBe(false)
    expect(
      isAllowedContactActivity({
        ...unscoped,
        activityType: "webPageVisited",
        referenceType: "adProvider",
      }),
    ).toBe(false)
  })
})

describe("channel order activity", () => {
  test("accepts only the unscoped (channelOrderCreated, inbox) pair", () => {
    const pair = {
      activityType: "channelOrderCreated",
      referenceType: "inbox",
    } as const
    expect(
      isAllowedContactActivity({
        ...pair,
        parentReferenceId: UNSCOPED_PARENT_REFERENCE_ID,
      }),
    ).toBe(true)
    expect(isAllowedContactActivity({ ...pair, parentReferenceId: "7" })).toBe(
      false,
    )
    expect(
      isAllowedContactActivity({
        activityType: "channelOrderCreated",
        parentReferenceId: UNSCOPED_PARENT_REFERENCE_ID,
        referenceType: "channelPost",
      }),
    ).toBe(false)
  })
})

describe("contact activity fixed references", () => {
  const configs: [string, ContactActivityFilterConfig][] = Object.entries(
    CONTACT_ACTIVITY_FILTERS,
  )
  const referenceKey = (reference: ContactActivityReference) =>
    `${reference.parentReferenceId}:${reference.referenceId}`

  test("every public fixed value of a reference type maps to its own reference, in every field", () => {
    const valueByReference = new Map<string, string>()
    const referenceByValue = new Map<string, string>()
    for (const [, config] of configs) {
      for (const [value, reference] of Object.entries(config.fixedReferences)) {
        const key = `${config.referenceType}|${referenceKey(reference)}`
        const valueKey = `${config.referenceType}|${value}`
        expect(valueByReference.get(key) ?? value).toBe(value)
        expect(referenceByValue.get(valueKey) ?? key).toBe(key)
        valueByReference.set(key, value)
        referenceByValue.set(valueKey, key)
      }
    }
  })

  test("fixed references never use a real id or the reserved scope sentinel", () => {
    for (const [field, config] of configs) {
      for (const reference of Object.values(config.fixedReferences)) {
        expect(
          config.parentScoped,
          `${field} fixes a value of a parent-scoped reference`,
        ).toBe(false)
        expect(reference.parentReferenceId).toBe(UNSCOPED_PARENT_REFERENCE_ID)
      }
    }
    const providers = Object.entries(
      CONTACT_ACTIVITY_FILTERS.clickedAdProvider.fixedReferences,
    )
    for (const [, reference] of providers) {
      expect(reference.referenceId).not.toBe(NO_REFERENCE_ID)
      expect(reference.referenceId).not.toBe(UNSCOPED_PARENT_REFERENCE_ID)
    }
  })

  test("both provider fields share one provider table and fix no other values", () => {
    expect(CONTACT_ACTIVITY_FILTERS.originatedFromAdProvider).toMatchObject({
      fixedReferences:
        CONTACT_ACTIVITY_FILTERS.clickedAdProvider.fixedReferences,
      valueFormat: "fixed",
    })
  })

  test("a fixed value resolves to its reference and an id is not accepted where only fixed values are", () => {
    const config = CONTACT_ACTIVITY_FILTERS.clickedAdProvider
    expect(parseContactActivityReferences(config, ["google", "meta"])).toEqual([
      config.fixedReferences.google,
      config.fixedReferences.meta,
    ])
    expect(parseContactActivityReferences(config, "1")).toBeUndefined()
    expect(
      parseContactActivityReferences(config, ["meta", "7"]),
    ).toBeUndefined()
    expect(parseContactActivityReferences(config, "toString")).toBeUndefined()
  })

  test("the email No Topic value is still the no-reference sentinel", () => {
    expect(
      parseContactActivityReferences(CONTACT_ACTIVITY_FILTERS.emailSent, [
        "noTopic",
        "12",
      ]),
    ).toEqual([
      {
        parentReferenceId: UNSCOPED_PARENT_REFERENCE_ID,
        referenceId: NO_REFERENCE_ID,
      },
      { parentReferenceId: UNSCOPED_PARENT_REFERENCE_ID, referenceId: "12" },
    ])
  })
})

describe("contact activity migration CHECK parity", () => {
  test("lists exactly the registry's allowed pairs", () => {
    const check = readLatestPairCheck()
    expect(check).toBeDefined()

    const clauses = check?.match(/\("activityType" = '[^)]+\)/g) ?? []
    expect(clauses).toHaveLength(CONTACT_ACTIVITY_ALLOWED_PAIRS.length)
    for (const pair of CONTACT_ACTIVITY_ALLOWED_PAIRS) {
      const operator = pair.parentScoped ? "<>" : "="
      expect(check).toContain(
        `("activityType" = '${pair.activityType}' AND "referenceType" = '${pair.referenceType}' AND "parentReferenceId" ${operator} ${UNSCOPED_PARENT_REFERENCE_ID})`,
      )
    }
  })

  test("creates the enums from the registry values", () => {
    const sql = readActivityEnumMigrations()
    for (const value of contactActivityTypes.options) {
      expect(sql).toContain(`'${value}'`)
    }
    for (const value of contactActivityReferenceTypes.options) {
      expect(sql).toContain(`'${value}'`)
    }
  })
})
