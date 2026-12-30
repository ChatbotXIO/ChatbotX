import { describe, expect, test } from "vitest"
import { z } from "zod"
import {
  actionSteps,
  flowSpecStepTypes,
  LEAD_CONNECTOR_ACTION_SPECS,
  type LeadConnectorAction,
  type LeadConnectorFieldKey,
  leadConnectorActions,
  leadConnectorRequestSchema,
  leadConnectorStepDefaultFn,
  leadConnectorStepSchema,
  remapReferences,
} from "../src"

const MINIMUM_FIELDS: Record<LeadConnectorAction, Record<string, string>> = {
  searchContacts: { query: "jane" },
  searchDuplicateContact: { email: "jane@example.com" },
  getContact: { crmContactId: "c1" },
  createContact: {},
  updateContact: { crmContactId: "c1" },
  upsertContact: { phone: "+15550100" },
  deleteContact: { crmContactId: "c1" },
  searchOpportunities: {},
  getPipelines: {},
  getOpportunity: { crmOpportunityId: "o1" },
  createOpportunity: { crmPipelineId: "p1", name: "Deal", status: "open" },
  updateOpportunity: { crmOpportunityId: "o1" },
  upsertOpportunity: { crmPipelineId: "p1", crmContactId: "c1" },
  deleteOpportunity: { crmOpportunityId: "o1" },
  updateOpportunityStatus: { crmOpportunityId: "o1", status: "won" },
}

const REQUIRED_MESSAGE_PATTERN = /is required$/
const VENDOR_NAME_PATTERN = /high\s*level/i

const parse = (action: string, fields: Record<string, unknown>) =>
  leadConnectorRequestSchema.safeParse({ action, fields })

const issuesOf = (result: ReturnType<typeof parse>) =>
  result.success
    ? []
    : result.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      }))

const validStep = (
  action: LeadConnectorAction = "getContact",
  overrides: Record<string, unknown> = {},
) => ({
  ...leadConnectorStepDefaultFn(),
  request: { action, fields: MINIMUM_FIELDS[action] },
  ...overrides,
})

describe("LeadConnector action specs", () => {
  test("lists the 15 actions", () => {
    expect(leadConnectorActions.options).toEqual(Object.keys(MINIMUM_FIELDS))
    expect(Object.keys(LEAD_CONNECTOR_ACTION_SPECS)).toEqual(
      leadConnectorActions.options,
    )
  })

  test("required and requireOneOf fields are part of the action's fields", () => {
    for (const spec of Object.values(LEAD_CONNECTOR_ACTION_SPECS)) {
      for (const key of [...spec.required, ...(spec.requireOneOf ?? [])]) {
        expect(spec.fields).toContain(key)
      }
    }
  })
})

describe("LeadConnector request schema", () => {
  test.each(
    leadConnectorActions.options,
  )("%s parses with its minimum fields", (action) => {
    expect(issuesOf(parse(action, MINIMUM_FIELDS[action]))).toEqual([])
  })

  const requiredCases = leadConnectorActions.options.flatMap((action) =>
    LEAD_CONNECTOR_ACTION_SPECS[action].required.map(
      (key) => [action, key] as [LeadConnectorAction, LeadConnectorFieldKey],
    ),
  )

  test.each(
    requiredCases,
  )("%s reports a missing or blank %s at its path", (action, key) => {
    const { [key]: _omitted, ...rest } = MINIMUM_FIELDS[action]

    for (const fields of [rest, { ...rest, [key]: "  " }]) {
      const issues = issuesOf(parse(action, fields))
      expect(issues.map((issue) => issue.path)).toEqual([`fields.${key}`])
      expect(issues[0]?.message).toMatch(REQUIRED_MESSAGE_PATTERN)
    }
  })

  test("reports each required field when fields is omitted", () => {
    const result = leadConnectorRequestSchema.safeParse({
      action: "getContact",
    })

    expect(issuesOf(result)).toEqual([
      { path: "fields.crmContactId", message: "Contact id is required" },
    ])
  })

  test.each(
    leadConnectorActions.options,
  )("%s rejects unknown fields", (action) => {
    expect(
      parse(action, { ...MINIMUM_FIELDS[action], nope: "x" }).success,
    ).toBe(false)
  })

  test("rejects another action's field and an unknown action", () => {
    expect(
      parse("getContact", { crmContactId: "c1", query: "x" }).success,
    ).toBe(false)
    expect(parse("dropContact", {}).success).toBe(false)
  })

  test.each([
    "upsertContact",
    "searchDuplicateContact",
  ])("%s needs email or phone", (action) => {
    expect(issuesOf(parse(action, { email: " " }))).toEqual([
      { path: "fields.email", message: "Email or Phone is required" },
      { path: "fields.phone", message: "Email or Phone is required" },
    ])
    expect(parse(action, { email: "{{email}}" }).success).toBe(true)
    expect(parse(action, { phone: "{{phone}}" }).success).toBe(true)
  })

  test("accepts `all` as a status only when searching", () => {
    expect(parse("searchOpportunities", { status: "all" }).success).toBe(true)
    for (const action of [
      "createOpportunity",
      "updateOpportunity",
      "upsertOpportunity",
      "updateOpportunityStatus",
    ] as const) {
      const issues = issuesOf(
        parse(action, { ...MINIMUM_FIELDS[action], status: "all" }),
      )
      expect(issues.map((issue) => issue.path)).toEqual(["fields.status"])
    }
  })

  test("accepts a listed status or a variable, and nothing else", () => {
    const base = MINIMUM_FIELDS.updateOpportunityStatus
    for (const status of ["open", "won", "lost", "abandoned", "{{stage}}"]) {
      expect(
        parse("updateOpportunityStatus", { ...base, status }).success,
      ).toBe(true)
    }
    expect(
      parse("updateOpportunityStatus", { ...base, status: "paid" }).success,
    ).toBe(false)
  })

  test("limits a literal limit to 1..100 and defaults it to 1", () => {
    for (const limit of ["1", "100", "{{n}}", ""]) {
      expect(parse("searchContacts", { query: "jane", limit }).success).toBe(
        true,
      )
    }
    for (const limit of ["0", "101", "1.5", "-1", "ten"]) {
      const issues = issuesOf(parse("searchContacts", { query: "jane", limit }))
      expect(issues.map((issue) => issue.path)).toEqual(["fields.limit"])
    }

    const result = parse("searchContacts", { query: "jane" })
    expect(result.success && result.data.fields.limit).toBe("1")
  })

  test("accepts a literal monetary value of 0 or more, or a variable", () => {
    const base = MINIMUM_FIELDS.createOpportunity
    for (const monetaryValue of ["0", "220", "19.5", "{{total}}", ""]) {
      expect(
        parse("createOpportunity", { ...base, monetaryValue }).success,
      ).toBe(true)
    }
    for (const monetaryValue of ["-1", "abc", "Infinity"]) {
      expect(
        parse("createOpportunity", { ...base, monetaryValue }).success,
      ).toBe(false)
    }
  })

  test("keeps custom fields as the typed text", () => {
    const customFields = '[{"id":"a","field_value":{{score}}}]'
    const result = parse("createContact", { customFields })

    expect(result.success && result.data.fields.customFields).toBe(customFields)
  })

  const CONTACT_SOURCES = [
    "searchContacts",
    "searchDuplicateContact",
    "createContact",
    "upsertContact",
  ]
  const ID_SOURCES: Partial<Record<LeadConnectorFieldKey, string[]>> = {
    crmContactId: CONTACT_SOURCES,
    crmOpportunityId: [
      "searchOpportunities",
      "createOpportunity",
      "upsertOpportunity",
    ],
    crmPipelineId: ["getPipelines"],
    crmStageId: ["getPipelines"],
    crmUserId: ["no action", "assignedTo", "in the CRM"],
    crmCampaignId: ["no action", "in the CRM"],
  }

  test.each(
    leadConnectorActions.options,
  )("%s says where each CRM id comes from", (action) => {
    const variant = z
      .toJSONSchema(leadConnectorRequestSchema, { io: "input" })
      .oneOf?.map(
        (item) =>
          item as { properties: Record<string, z.core.JSONSchema.JSONSchema> },
      )
      .find(({ properties }) => properties.action?.const === action)
    const described = variant?.properties.fields?.properties ?? {}

    for (const key of LEAD_CONNECTOR_ACTION_SPECS[action].fields) {
      const { description } = described[key] as { description?: string }
      expect(description).toBeTruthy()
      if (key.startsWith("crm")) {
        expect(ID_SOURCES[key]).toBeDefined()
      }
      for (const source of ID_SOURCES[key] ?? []) {
        expect(description?.toLowerCase()).toContain(source.toLowerCase())
      }
    }
  })

  test("never names the vendor in descriptions or messages", () => {
    const failures = leadConnectorActions.options.flatMap((action) =>
      issuesOf(parse(action, { nope: 1 })).map((issue) => issue.message),
    )
    const text = JSON.stringify([
      failures,
      leadConnectorStepSchema.toJSONSchema({ io: "input" }),
    ])

    expect(text).not.toMatch(VENDOR_NAME_PATTERN)
  })
})

describe("LeadConnector step schema", () => {
  test("creates a default step that needs filling in", () => {
    const value = leadConnectorStepDefaultFn()

    expect(value).toMatchObject({
      stepType: "leadConnector",
      request: { action: "upsertContact", fields: {} },
      mapping: [],
    })
    expect(value.states.map((state) => state.stateType)).toEqual([
      "success",
      "error",
    ])
    expect(leadConnectorStepSchema.safeParse(value).success).toBe(false)
  })

  test("is registered with the action steps and not in the flow spec", () => {
    expect(actionSteps).toContain(leadConnectorStepSchema)
    expect(flowSpecStepTypes.map((item) => item.type)).not.toContain(
      "leadConnector",
    )
  })

  test("bounds the JSON path and fallback lengths", () => {
    const mapped = (jsonPath: string, fallback?: string) =>
      leadConnectorStepSchema.safeParse(
        validStep("getContact", {
          mapping: [{ jsonPath, outputFieldId: "1", fallback }],
        }),
      ).success

    expect(mapped("a".repeat(200), "b".repeat(5000))).toBe(true)
    expect(mapped("a".repeat(201))).toBe(false)
    expect(mapped("a", "b".repeat(5001))).toBe(false)
    expect(mapped("")).toBe(false)
  })

  test.each([
    ["jsonPath", "JSON path is required"],
    ["outputFieldId", "Custom field is required"],
  ])("names a missing or blank mapping %s", (key, message) => {
    const row = { jsonPath: "contact.id", outputFieldId: "1" }

    for (const value of [undefined, "  "]) {
      const result = leadConnectorStepSchema.safeParse(
        validStep("getContact", { mapping: [{ ...row, [key]: value }] }),
      )

      expect(
        result.error?.issues.map((issue) => [issue.path, issue.message]),
      ).toEqual([[["mapping", 0, key], message]])
    }
  })

  test.each([
    "contact.id",
    "contacts.0.email",
    "contacts[0].email",
    "$.contact.id",
    "$",
    '$["a-b"].c',
    "$type",
  ])("accepts and keeps the path %s", (jsonPath) => {
    const mapping = [{ jsonPath, outputFieldId: "1" }]

    expect(
      leadConnectorStepSchema.parse(validStep("getContact", { mapping }))
        .mapping,
    ).toEqual(mapping)
  })

  test.each([
    "contacts[*].id",
    "$..id",
    "contacts[0",
    "contacts[?(@.id)]",
    "contact.",
  ])("refuses the path %s, which reads nothing", (jsonPath) => {
    const result = leadConnectorStepSchema.safeParse(
      validStep("getContact", { mapping: [{ jsonPath, outputFieldId: "1" }] }),
    )

    expect(
      result.error?.issues.map((issue) => [issue.path, issue.message]),
    ).toEqual([[["mapping", 0, "jsonPath"], "JSON path is not valid"]])
  })

  test("allows keys to remove on search and get actions only", () => {
    for (const action of leadConnectorActions.options) {
      const result = leadConnectorStepSchema.safeParse(
        validStep(action, { keysToRemove: "attributions,dateAdded" }),
      )
      expect(result.success).toBe(
        LEAD_CONNECTOR_ACTION_SPECS[action].effect === "read",
      )
      if (!result.success) {
        expect(result.error.issues.map((issue) => issue.path)).toEqual([
          ["keysToRemove"],
        ])
      }
      expect(
        leadConnectorStepSchema.safeParse(
          validStep(action, { keysToRemove: "" }),
        ).success,
      ).toBe(true)
    }
  })

  test("remapping a flow changes outputFieldId and leaves CRM ids alone", () => {
    const step = validStep("searchOpportunities", {
      request: {
        action: "searchOpportunities",
        fields: {
          crmContactId: "1",
          crmPipelineId: "1",
          crmStageId: "1",
          crmUserId: "1",
          crmCampaignId: "1",
        },
      },
      mapping: [{ jsonPath: "a", outputFieldId: "1" }],
    })
    const idMap = new Map([["1", "2"]])

    const remapped = remapReferences(step, {
      customField: idMap,
      pipeline: idMap,
      pipelineStage: idMap,
    })

    expect(remapped.request).toEqual(step.request)
    expect(remapped.mapping).toEqual([{ jsonPath: "a", outputFieldId: "2" }])
  })
})
