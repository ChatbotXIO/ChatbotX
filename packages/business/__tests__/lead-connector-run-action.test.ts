// @vitest-environment node

import {
  LEAD_CONNECTOR_ACTION_SPECS,
  type LeadConnectorAction,
  type LeadConnectorRequest,
  leadConnectorActions,
} from "@chatbotx.io/flow-config"
import {
  beforeEach,
  describe,
  expect,
  type MockInstance,
  test,
  vi,
} from "vitest"

const mocks = vi.hoisted(() => ({
  runCrmCall: vi.fn(),
  loggerError: vi.fn(),
}))

vi.mock("@chatbotx.io/integration-leadconnector", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@chatbotx.io/integration-leadconnector")
  >()),
  runCrmCall: mocks.runCrmCall,
}))

vi.mock("../src/logger", () => ({
  logger: {
    error: mocks.loggerError,
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}))

const { connectionInactiveException, notFoundException } = await import(
  "../src/errors"
)
const { integrationLeadConnectorService, leadConnectorActionService } =
  await import("../src/integration-lead-connector")

let getFreshAuth: MockInstance<
  typeof integrationLeadConnectorService.getFreshAuth
>
let findByWorkspace: MockInstance<
  typeof integrationLeadConnectorService.findByWorkspace
>

const PLACEHOLDER = /\{\{([^{}\n]+)\}\}/g

/** The blank-safe resolver's contract: unknown is "", `json` escapes. */
const resolver = (values: Record<string, string> = {}) =>
  vi.fn(async (text: string, opts?: { json?: boolean }) =>
    text.replace(PLACEHOLDER, (_match, name: string) => {
      const value = values[name.trim()] ?? ""
      return opts?.json ? JSON.stringify(value).slice(1, -1) : value
    }),
  )

const run = (
  action: string,
  fields: Record<string, string>,
  values: Record<string, string> = {},
  keysToRemove?: string,
) =>
  leadConnectorActionService.run({
    workspaceId: "ws-1",
    request: { action, fields } as LeadConnectorRequest,
    keysToRemove,
    resolveText: resolver(values),
  })

const sentCall = () => mocks.runCrmCall.mock.calls[0]?.[1]

const crmResult = (body: unknown, overrides: object = {}) => ({
  ok: true,
  statusCode: 200,
  durationMs: 12,
  body,
  ...overrides,
})

const notCalled = (errorMessage: string) => ({
  status: "failed",
  statusCode: null,
  durationMs: 0,
  body: undefined,
  errorMessage,
  // Which one is checked by "fixed messages" below.
  errorDetails: expect.objectContaining({ code: expect.any(String) }),
})

const nothingCalled = {
  status: "nothingFound",
  statusCode: null,
  durationMs: 0,
  body: undefined,
}

beforeEach(() => {
  mocks.runCrmCall.mockReset().mockResolvedValue(crmResult({ ok: 1 }))
  mocks.loggerError.mockReset()
  getFreshAuth = vi
    .spyOn(integrationLeadConnectorService, "getFreshAuth")
    .mockResolvedValue({ tokens: { accessToken: "secret-token" } } as never)
  findByWorkspace = vi
    .spyOn(integrationLeadConnectorService, "findByWorkspace")
    .mockResolvedValue({ id: "1", connectionStatus: "connected" } as never)
})

describe("blank values", () => {
  test("omits optional fields that are blank or resolve to blank", async () => {
    await run("createContact", {
      firstName: "  Ann  ",
      lastName: "",
      email: "{{email}}",
      city: "   ",
      tags: " , {{none}}",
    })

    expect(sentCall()).toEqual({
      action: "createContact",
      contact: { firstName: "Ann" },
    })
    expect(mocks.runCrmCall.mock.calls[0]?.[0]).toBe("secret-token")
  })

  test.each([
    ["getContact", "crmContactId", "Contact id is required"],
    ["deleteContact", "crmContactId", "Contact id is required"],
    ["updateContact", "crmContactId", "Contact id is required"],
    ["getOpportunity", "crmOpportunityId", "Opportunity id is required"],
    ["deleteOpportunity", "crmOpportunityId", "Opportunity id is required"],
  ])("%s fails without a call when %s is blank", async (action, key, message) => {
    for (const value of ["", "  ", "{{missing}}"]) {
      expect(await run(action, { [key]: value })).toEqual(notCalled(message))
    }
    expect(mocks.runCrmCall).not.toHaveBeenCalled()
  })

  test("fails without a call when a required upsert opportunity id is blank", async () => {
    expect(
      await run("upsertOpportunity", {
        crmPipelineId: "p1",
        crmContactId: "{{missing}}",
      }),
    ).toEqual(notCalled("Contact id is required"))
    expect(mocks.runCrmCall).not.toHaveBeenCalled()
  })

  test("finds nothing without a call when the query resolves to blank", async () => {
    expect(await run("searchContacts", { query: "{{email}}" })).toEqual(
      nothingCalled,
    )
    expect(await run("searchContacts", { query: " " })).toEqual(
      notCalled("Query is required"),
    )
    expect(mocks.runCrmCall).not.toHaveBeenCalled()
  })

  test.each([
    "crmUserId",
    "crmContactId",
    "status",
    "crmPipelineId",
    "crmStageId",
    "query",
    "crmCampaignId",
    "country",
  ])("finds nothing without a call when the %s filter resolves to blank", async (key) => {
    expect(await run("searchOpportunities", { [key]: "{{missing}}" })).toEqual(
      nothingCalled,
    )
    expect(mocks.runCrmCall).not.toHaveBeenCalled()
  })

  test("uses the default limit when it is blank and omits the default calendar option", async () => {
    await run("searchOpportunities", {
      limit: "{{missing}}",
      getCalendarEvents: "default",
    })

    expect(sentCall()).toEqual({
      action: "searchOpportunities",
      filters: { limit: 1 },
    })
  })

  test.each([
    ["yes", true],
    ["no", false],
  ])("sends calendar option %s as a boolean", async (option, expected) => {
    await run("searchOpportunities", { getCalendarEvents: option })

    expect(sentCall().filters.getCalendarEvents).toBe(expected)
  })

  test("duplicate search by an email the contact lacks finds nothing", async () => {
    expect(await run("searchDuplicateContact", { email: "{{email}}" })).toEqual(
      nothingCalled,
    )
    expect(mocks.runCrmCall).not.toHaveBeenCalled()
  })

  test("duplicate search omits the one blank value", async () => {
    await run(
      "searchDuplicateContact",
      { email: "{{email}}", phone: "{{phone}}" },
      { phone: "+15550100" },
    )

    expect(sentCall()).toEqual({
      action: "searchDuplicateContact",
      phone: "+15550100",
    })
  })

  test("duplicate search with nothing filled in fails", async () => {
    expect(await run("searchDuplicateContact", {})).toEqual(
      notCalled("Email or Phone is required"),
    )
  })

  test("upsert contact with email and phone blank fails without a call", async () => {
    expect(
      await run("upsertContact", {
        firstName: "Ann",
        email: "{{email}}",
        phone: "",
      }),
    ).toEqual(notCalled("Email or Phone is required"))
    expect(mocks.runCrmCall).not.toHaveBeenCalled()
  })

  test("create contact with nothing left to send fails without a call", async () => {
    expect(
      await run("createContact", {
        firstName: "{{missing}}",
        email: "",
        tags: " , {{missing}}",
        customFields: '[{"id":"a","fieldValue":["{{missing}}"]}]',
      }),
    ).toEqual(notCalled("At least one contact field is required"))
    expect(await run("createContact", {})).toEqual(
      notCalled("At least one contact field is required"),
    )
    expect(mocks.runCrmCall).not.toHaveBeenCalled()
  })

  test.each([
    ["tags", { tags: "vip" }],
    ["custom fields", { customFields: '[{"id":"a","fieldValue":0}]' }],
  ])("creates a contact that has only %s", async (_name, fields) => {
    await run("createContact", fields)

    expect(mocks.runCrmCall).toHaveBeenCalledTimes(1)
  })

  test("sends an update whose optional fields are all blank", async () => {
    await run("updateContact", { crmContactId: "c1", city: "{{city}}" })

    expect(sentCall()).toEqual({
      action: "updateContact",
      contactId: "c1",
      contact: {},
    })
  })
})

/** Every field's own value, so that swapping any two of them shows. */
const FILLED: Record<string, string> = {
  query: "the query",
  limit: "7",
  crmContactId: "contact-id",
  crmOpportunityId: "opportunity-id",
  crmPipelineId: "pipeline-id",
  crmStageId: "stage-id",
  crmUserId: "user-id",
  crmCampaignId: "campaign-id",
  status: "won",
  firstName: "the first name",
  lastName: "the last name",
  name: "the name",
  email: "the email",
  phone: "the phone",
  address1: "the address",
  city: "the city",
  state: "the state",
  postalCode: "the postal code",
  country: "the country",
  website: "the website",
  tags: "tag one, tag two",
  customFields: '[{"id":"field-id","key":"field-key","fieldValue":"gold"}]',
  monetaryValue: "12.5",
  getCalendarEvents: "yes",
}

const SENT_CUSTOM_FIELDS = [
  { id: "field-id", key: "field-key", fieldValue: "gold" },
]
const SENT_CONTACT = {
  firstName: "the first name",
  lastName: "the last name",
  name: "the name",
  email: "the email",
  phone: "the phone",
  address1: "the address",
  city: "the city",
  state: "the state",
  postalCode: "the postal code",
  country: "the country",
  website: "the website",
  tags: ["tag one", "tag two"],
  customFields: SENT_CUSTOM_FIELDS,
}
const SENT_OPPORTUNITY = {
  pipelineId: "pipeline-id",
  pipelineStageId: "stage-id",
  name: "the name",
  status: "won",
  assignedTo: "user-id",
  monetaryValue: 12.5,
  customFields: SENT_CUSTOM_FIELDS,
}

const SENT_CALLS: Record<LeadConnectorAction, object> = {
  searchContacts: { query: "the query", limit: 7 },
  searchDuplicateContact: { email: "the email", phone: "the phone" },
  getContact: { contactId: "contact-id" },
  createContact: { contact: SENT_CONTACT },
  updateContact: { contactId: "contact-id", contact: SENT_CONTACT },
  upsertContact: { contact: SENT_CONTACT },
  deleteContact: { contactId: "contact-id" },
  searchOpportunities: {
    filters: {
      assignedTo: "user-id",
      contactId: "contact-id",
      status: "won",
      pipelineId: "pipeline-id",
      pipelineStageId: "stage-id",
      query: "the query",
      campaignId: "campaign-id",
      country: "the country",
      getCalendarEvents: true,
      limit: 7,
    },
  },
  getPipelines: {},
  getOpportunity: { opportunityId: "opportunity-id" },
  createOpportunity: {
    opportunity: { ...SENT_OPPORTUNITY, contactId: "contact-id" },
  },
  updateOpportunity: {
    opportunityId: "opportunity-id",
    opportunity: SENT_OPPORTUNITY,
  },
  upsertOpportunity: {
    opportunity: { ...SENT_OPPORTUNITY, contactId: "contact-id" },
  },
  deleteOpportunity: { opportunityId: "opportunity-id" },
  updateOpportunityStatus: { opportunityId: "opportunity-id", status: "won" },
}

describe("every field filled in", () => {
  test("each field has a value of its own", () => {
    expect(new Set(Object.values(FILLED)).size).toBe(Object.keys(FILLED).length)
  })

  test.each(
    leadConnectorActions.options,
  )("%s sends each field in its own place", async (action) => {
    const fields = Object.fromEntries(
      LEAD_CONNECTOR_ACTION_SPECS[action].fields.map((key) => [
        key,
        FILLED[key] as string,
      ]),
    )

    await run(action, fields)

    expect(mocks.runCrmCall).toHaveBeenCalledTimes(1)
    expect(sentCall()).toStrictEqual({ action, ...SENT_CALLS[action] })
  })
})

describe("custom fields", () => {
  const customFields = async (
    text: string,
    values: Record<string, string> = {},
  ) => {
    await run("createContact", { customFields: text }, values)
    return sentCall().contact.customFields
  }

  test("drops rows with a blank value and keeps the rest", async () => {
    const text = JSON.stringify([
      { id: "a", fieldValue: "{{missing}}" },
      { id: "b", fieldValue: "" },
      { id: "c", fieldValue: "  " },
      { id: "d", fieldValue: null },
      { id: "e", fieldValue: [] },
      { id: "f", fieldValue: 0 },
      { key: "g", fieldValue: false },
      { id: "h", fieldValue: { url: "x" } },
      { id: "i", fieldValue: ["a"] },
    ])

    expect(await customFields(text)).toEqual([
      { id: "f", fieldValue: 0 },
      { key: "g", fieldValue: false },
      { id: "h", fieldValue: { url: "x" } },
      { id: "i", fieldValue: ["a"] },
    ])
  })

  test("drops null and blank items from an array value", async () => {
    const text = JSON.stringify([
      { id: "a", fieldValue: ["{{missing}}", null, "  ", "x", 0, false, ""] },
      { id: "b", fieldValue: ["{{missing}}", null] },
      { id: "c", fieldValue: { url: "", list: [""] } },
    ])

    expect(await customFields(text)).toEqual([
      { id: "a", fieldValue: ["x", 0, false] },
      { id: "c", fieldValue: { url: "", list: [""] } },
    ])
  })

  test("omits customFields when no row is left", async () => {
    await run("createContact", {
      firstName: "Ann",
      customFields: '[{"id":"a","fieldValue":{{missing}}}]',
    })

    expect(sentCall().contact).toEqual({ firstName: "Ann" })
  })

  test("sends field_value as fieldValue and prefers fieldValue", async () => {
    expect(
      await customFields(
        '[{"id":"a","field_value":"x"},{"id":"b","fieldValue":"y","field_value":"z"}]',
      ),
    ).toEqual([
      { id: "a", fieldValue: "x" },
      { id: "b", fieldValue: "y" },
    ])
  })

  test("trims the id and key of a row, and leaves its value alone", async () => {
    expect(
      await customFields(
        '[{"id":" a ","fieldValue":" x "},{"key":"{{key}}","fieldValue":"y"}]',
        { key: " b\n" },
      ),
    ).toEqual([
      { id: "a", fieldValue: " x " },
      { key: "b", fieldValue: "y" },
    ])
  })

  const OPPORTUNITY_FIELDS = {
    createOpportunity: { crmPipelineId: "p1", name: "Deal", status: "open" },
    updateOpportunity: { crmOpportunityId: "o1" },
    upsertOpportunity: { crmPipelineId: "p1", crmContactId: "c1" },
  }

  test.each(
    Object.entries(OPPORTUNITY_FIELDS) as [LeadConnectorAction, object][],
  )("%s sends a key without its opportunity prefix", async (action, fields) => {
    await run(
      action,
      {
        ...fields,
        customFields:
          '[{"key":"opportunity.a","fieldValue":"1"},{"key":"{{key}}","fieldValue":"2"},{"key":"c","fieldValue":"3"},{"id":"d","key":"opportunity.","fieldValue":"4"},{"id":"opportunity.e","fieldValue":"5"}]',
      },
      { key: " opportunity.b " },
    )

    expect(sentCall().opportunity.customFields).toStrictEqual([
      { key: "a", fieldValue: "1" },
      { key: "b", fieldValue: "2" },
      { key: "c", fieldValue: "3" },
      { id: "d", fieldValue: "4" },
      { id: "opportunity.e", fieldValue: "5" },
    ])
  })

  test("a contact's key is sent as typed", async () => {
    expect(
      await customFields(
        '[{"key":"contact.a","fieldValue":"1"},{"key":"opportunity.b","fieldValue":"2"}]',
      ),
    ).toEqual([
      { key: "contact.a", fieldValue: "1" },
      { key: "opportunity.b", fieldValue: "2" },
    ])
  })

  test("a value with quotes, line breaks and braces stays one string", async () => {
    const tricky = 'He said "hi"\n{{email}} \\ "},{"id":"z'

    expect(
      await customFields(
        '[{"id":"a","fieldValue":"{{note}}"},{"id":"b","fieldValue":{{ note }}}]',
        { note: tricky, email: "leak@example.com" },
      ),
    ).toEqual([
      { id: "a", fieldValue: tricky },
      { id: "b", fieldValue: tricky },
    ])
  })

  test("an unquoted variable is sent as a string and may sit after a quoted brace", async () => {
    expect(
      await customFields('[{"key":"a \\" {{x}}","fieldValue":{{score}}}]', {
        score: "42",
        x: "y",
      }),
    ).toEqual([{ key: 'a " y', fieldValue: "42" }])
  })

  test("resolves the text once, as JSON", async () => {
    const resolveText = resolver({ score: "1" })
    await leadConnectorActionService.run({
      workspaceId: "ws-1",
      request: {
        action: "createContact",
        fields: { customFields: '[{"id":"a","fieldValue":{{score}}}]' },
      },
      resolveText,
    })

    expect(resolveText.mock.calls).toEqual([
      ['[{"id":"a","fieldValue":"{{score}}"}]', { json: true }],
    ])
  })

  test("omits a field that is only a variable which resolves to blank", async () => {
    await run("createContact", {
      firstName: "Ann",
      customFields: "{{missing}}",
    })

    expect(sentCall().contact).toEqual({ firstName: "Ann" })
  })

  const SHAPE =
    'Custom fields must be a JSON array of { "id" or "key", "fieldValue" }'

  test.each([
    "not json",
    '{"id":"a","fieldValue":1}',
    '["a"]',
    '[{"fieldValue":"x"}]',
    '[{"id":"{{missing}}","fieldValue":"x"}]',
    '[{"id":"a"}]',
    '[{"id":"a","fieldValue":"\\{{note}}"}]',
  ])("fails without a call for %s", async (text) => {
    expect(
      await run("createContact", { customFields: text }, { note: '"x' }),
    ).toEqual(notCalled(SHAPE))
    expect(mocks.runCrmCall).not.toHaveBeenCalled()
  })

  test.each([
    "opportunity.",
    " opportunity. ",
  ])("fails without a call for an opportunity key of only %j", async (key) => {
    expect(
      await run("updateOpportunity", {
        crmOpportunityId: "o1",
        customFields: JSON.stringify([{ key, fieldValue: "x" }]),
      }),
    ).toEqual(notCalled(SHAPE))
    expect(mocks.runCrmCall).not.toHaveBeenCalled()
  })
})

describe("values", () => {
  test.each([
    ["searchContacts", { query: "ab" }, "Query must be at least 3 characters"],
    [
      "searchContacts",
      { query: "abc", limit: "101" },
      "Limit must be a whole number from 1 to 100",
    ],
    [
      "searchContacts",
      { query: "abc", limit: "{{n}}" },
      "Limit must be a whole number from 1 to 100",
    ],
    [
      "updateOpportunityStatus",
      { crmOpportunityId: "o1", status: "paid" },
      "Status must be open, won, lost or abandoned",
    ],
    [
      "updateOpportunityStatus",
      { crmOpportunityId: "o1", status: "all" },
      "Status must be open, won, lost or abandoned",
    ],
    [
      "searchOpportunities",
      { status: "paid" },
      "Status must be open, won, lost, abandoned or all",
    ],
    [
      "updateOpportunity",
      { crmOpportunityId: "o1", monetaryValue: "abc" },
      "Monetary value must be a number of 0 or more",
    ],
    [
      "updateOpportunity",
      { crmOpportunityId: "o1", monetaryValue: "-1" },
      "Monetary value must be a number of 0 or more",
    ],
  ])("%s %o fails without a call", async (action, fields, message) => {
    expect(await run(action, fields, { n: "1.5" })).toEqual(notCalled(message))
    expect(mocks.runCrmCall).not.toHaveBeenCalled()
  })

  test("sends a monetary value as a number and maps the CRM ids", async () => {
    await run(
      "createOpportunity",
      {
        crmPipelineId: "p1",
        crmStageId: "s1",
        crmUserId: "u1",
        crmContactId: "c1",
        name: "Deal",
        status: "{{status}}",
        monetaryValue: " 220 ",
      },
      { status: "open" },
    )

    expect(sentCall()).toEqual({
      action: "createOpportunity",
      opportunity: {
        pipelineId: "p1",
        pipelineStageId: "s1",
        assignedTo: "u1",
        contactId: "c1",
        name: "Deal",
        status: "open",
        monetaryValue: 220,
      },
    })
  })

  test("splits tags and drops blanks", async () => {
    await run("updateContact", { crmContactId: "c1", tags: "a, ,b" })

    expect(sentCall().contact.tags).toEqual(["a", "b"])
  })

  test("sends the status, campaign and limit of an opportunity search", async () => {
    await run("searchOpportunities", {
      status: "all",
      crmCampaignId: "k1",
      limit: "100",
    })

    expect(sentCall().filters).toEqual({
      status: "all",
      campaignId: "k1",
      limit: 100,
    })
  })
})

describe("results", () => {
  test.each([
    ["searchContacts", { query: "abc" }, { contacts: [], total: 0 }],
    ["searchDuplicateContact", { email: "a@b.co" }, { contact: null }],
    ["searchOpportunities", {}, { opportunities: [], meta: {} }],
  ])("%s with no match is nothingFound", async (action, fields, body) => {
    mocks.runCrmCall.mockResolvedValue(crmResult(body))

    expect(await run(action, fields)).toEqual({
      status: "nothingFound",
      statusCode: 200,
      durationMs: 12,
      body,
    })
  })

  test("judges nothingFound before removing keys", async () => {
    mocks.runCrmCall.mockResolvedValue(crmResult({ contact: null, a: 1 }))

    const result = await run(
      "searchDuplicateContact",
      { email: "a@b.co" },
      {},
      "contact",
    )

    expect(result).toMatchObject({ status: "nothingFound", body: { a: 1 } })
  })

  test("removes keys at any depth without changing the CRM's body", async () => {
    const body = {
      traceId: "t",
      contacts: [{ id: "1", traceId: "t", extra: { keep: 1, secret: 2 } }],
    }
    const original = structuredClone(body)
    mocks.runCrmCall.mockResolvedValue(crmResult(body))

    const result = await run(
      "searchContacts",
      { query: "abc" },
      {},
      " traceId, ,secret",
    )

    expect(result.status).toBe("success")
    expect(result.body).toEqual({
      contacts: [{ id: "1", extra: { keep: 1 } }],
    })
    expect(body).toEqual(original)
  })

  test("keeps every key on a write action", async () => {
    mocks.runCrmCall.mockResolvedValue(crmResult({ traceId: "t" }))

    const result = await run(
      "createContact",
      { firstName: "Ann" },
      {},
      "traceId",
    )

    expect(result.body).toEqual({ traceId: "t" })
  })

  test("judges success by ok, not by the status code", async () => {
    mocks.runCrmCall.mockResolvedValue(
      crmResult({ success: true }, { statusCode: 404 }),
    )

    expect(await run("deleteContact", { crmContactId: "c1" })).toMatchObject({
      status: "success",
      statusCode: 404,
    })
  })

  test("returns the CRM's failure and keeps the partial result", async () => {
    mocks.runCrmCall.mockResolvedValue(
      crmResult(
        { contact: { id: "c1" } },
        {
          ok: false,
          statusCode: 422,
          errorMessage: "bad tag",
          partial: "tagsNotAdded",
        },
      ),
    )

    expect(await run("upsertContact", { email: "a@b.co" })).toEqual({
      status: "failed",
      statusCode: 422,
      durationMs: 12,
      body: { contact: { id: "c1" } },
      errorMessage: "bad tag",
      partial: "tagsNotAdded",
    })
  })
})

describe("fixed messages", () => {
  const SECRET = "resolved-secret"
  const values = { secret: SECRET }

  test.each<[string, string, Record<string, string>, object]>([
    [
      "a required field",
      "getOpportunity",
      { crmOpportunityId: "{{missing}}" },
      { code: "fieldRequired", fields: ["crmOpportunityId"] },
    ],
    [
      "one of two fields",
      "upsertContact",
      { firstName: "{{secret}}", email: "{{missing}}" },
      { code: "oneFieldRequired", fields: ["email", "phone"] },
    ],
    [
      "an empty contact",
      "createContact",
      { firstName: "{{missing}}" },
      { code: "contactEmpty" },
    ],
    [
      "a short query",
      "searchContacts",
      { query: "ab" },
      { code: "queryTooShort", fields: ["query"], min: 3 },
    ],
    [
      "a limit",
      "searchContacts",
      { query: "abc", limit: "{{secret}}" },
      { code: "limitInvalid", fields: ["limit"], min: 1, max: 100 },
    ],
    [
      "a status",
      "updateOpportunityStatus",
      { crmOpportunityId: "o1", status: "{{secret}}" },
      {
        code: "statusInvalid",
        fields: ["status"],
        allowed: ["open", "won", "lost", "abandoned"],
      },
    ],
    [
      "a searched status",
      "searchOpportunities",
      { status: "{{secret}}" },
      {
        code: "statusInvalid",
        fields: ["status"],
        allowed: ["open", "won", "lost", "abandoned", "all"],
      },
    ],
    [
      "a monetary value",
      "updateOpportunity",
      { crmOpportunityId: "o1", monetaryValue: "{{secret}}" },
      { code: "monetaryValueInvalid", fields: ["monetaryValue"] },
    ],
    [
      "custom fields",
      "createContact",
      { customFields: "[{{secret}}]" },
      { code: "customFieldsInvalid", fields: ["customFields"] },
    ],
  ])("%s has a code, the field, and no resolved value", async (_name, action, fields, details) => {
    const result = await run(action, fields, values)

    expect(result.errorMessage).toBeTruthy()
    expect(result.errorDetails).toEqual(details)
    expect(JSON.stringify(result)).not.toContain(SECRET)
    expect(mocks.runCrmCall).not.toHaveBeenCalled()
  })

  test.each([
    [notFoundException("LeadConnector is not connected"), "notConnected"],
    [connectionInactiveException(), "needsReconnect"],
    [new Error("boom"), "unexpected"],
  ])("a token error has a code: %s", async (error, code) => {
    getFreshAuth.mockRejectedValue(error)

    expect((await run("getPipelines", {})).errorDetails).toEqual({ code })
  })

  test("the CRM call's code is passed on, and its own message has none", async () => {
    const failed = { ok: false, statusCode: 502, errorMessage: "text" }
    const errorDetails = { code: "httpError", httpStatus: 502 }
    mocks.runCrmCall.mockResolvedValueOnce(
      crmResult(undefined, { ...failed, errorDetails }),
    )
    expect((await run("getPipelines", {})).errorDetails).toEqual(errorDetails)

    mocks.runCrmCall.mockResolvedValueOnce(crmResult(undefined, failed))
    expect(await run("getPipelines", {})).not.toHaveProperty("errorDetails")
  })
})

describe("never throws", () => {
  test.each([
    [
      notFoundException("LeadConnector is not connected"),
      "The CRM is not connected",
    ],
    [connectionInactiveException(), "The CRM connection needs reconnecting"],
  ])("fails without a call: %s", async (error, message) => {
    getFreshAuth.mockRejectedValue(error)

    expect(await run("getPipelines", {})).toEqual(notCalled(message))
    expect(await run("searchContacts", { query: "{{email}}" })).toEqual(
      notCalled(message),
    )
    expect(mocks.runCrmCall).not.toHaveBeenCalled()
  })

  test("nothing found still needs a usable connection", async () => {
    getFreshAuth.mockRejectedValue(connectionInactiveException())

    expect(await run("searchContacts", { query: "{{email}}" })).toEqual(
      notCalled("The CRM connection needs reconnecting"),
    )
  })

  test.each([
    ["needs_reauth", "The CRM connection needs reconnecting"],
    [null, "The CRM is not connected"],
    ["connected", "The CRM action could not be completed"],
  ])("reads the status again after an unknown token error: %s", async (status, message) => {
    getFreshAuth.mockRejectedValue(new Error("refresh failed"))
    findByWorkspace.mockResolvedValue(
      status === null ? null : ({ id: "1", connectionStatus: status } as never),
    )

    expect(await run("getPipelines", {})).toEqual(notCalled(message))
    expect(findByWorkspace).toHaveBeenCalledWith({ workspaceId: "ws-1" })
    expect(mocks.runCrmCall).not.toHaveBeenCalled()
  })

  test("keeps the generic message when the status cannot be read", async () => {
    getFreshAuth.mockRejectedValue(new Error("refresh failed"))
    findByWorkspace.mockRejectedValue(new Error("database down"))

    expect(await run("getPipelines", {})).toEqual(
      notCalled("The CRM action could not be completed"),
    )
    expect(mocks.loggerError).toHaveBeenCalledTimes(1)
  })

  test.each([
    "auth",
    "resolver",
    "call",
  ])("returns fixed text when the %s throws, without logging values", async (source) => {
    const error = new Error("boom ann@example.com secret-token")
    const resolveText = resolver({ email: "ann@example.com" })
    if (source === "auth") {
      getFreshAuth.mockRejectedValue(error)
    } else if (source === "resolver") {
      resolveText.mockRejectedValue(error)
    } else {
      mocks.runCrmCall.mockRejectedValue(error)
    }

    const result = await leadConnectorActionService.run({
      workspaceId: "ws-1",
      request: {
        action: "upsertContact",
        fields: { email: "{{email}}" },
      },
      resolveText,
    })

    expect(result).toEqual(notCalled("The CRM action could not be completed"))
    const logged = JSON.stringify(mocks.loggerError.mock.calls)
    expect(mocks.loggerError).toHaveBeenCalledTimes(1)
    expect(logged).not.toContain("ann@example.com")
    expect(logged).not.toContain("secret-token")
  })
})
