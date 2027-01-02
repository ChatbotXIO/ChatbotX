import { beforeEach, describe, expect, test, vi } from "vitest"
import type { ContactInfoChange } from "../src/contact/contact-info-changes"

const mocks = vi.hoisted(() => ({
  listEnabledByTriggerType: vi.fn(),
  listAdEligibleInboxesByContacts: vi.fn(),
  existsByContactChannelSourceId: vi.fn(),
  findAttributionsByContactInboxes: vi.fn(),
  findAttributionsByAdReferral: vi.fn(),
  insertPendingConversionEvent: vi.fn(),
  error: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  adsConversionRuleRepository: {
    listEnabledByTriggerType: mocks.listEnabledByTriggerType,
  },
  contactInboxRepository: {
    listAdEligibleInboxesByContacts: mocks.listAdEligibleInboxesByContacts,
    existsByContactChannelSourceId: mocks.existsByContactChannelSourceId,
  },
  adsConversionEventRepository: {
    findAttributionsByContactInboxes: mocks.findAttributionsByContactInboxes,
    findAttributionsByAdReferral: mocks.findAttributionsByAdReferral,
  },
}))
vi.mock("../src/ads-conversion/shared", () => ({
  insertPendingConversionEvent: mocks.insertPendingConversionEvent,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: mocks.error, info: vi.fn() },
}))

const { recordContactInfoOccurrences } = await import(
  "../src/ads-conversion/contact-info-evaluator"
)

const tx = { __tx: true } as never

const rule = (
  fields: ("phone" | "email")[],
  overrides: Record<string, unknown> = {},
) =>
  ({
    id: "r1",
    workspaceId: "1",
    channel: "messenger",
    integrationMessengerId: "201",
    integrationWhatsappId: null,
    integrationInstagramId: null,
    integrationFacebookAdsId: null,
    eventType: "lead",
    trigger: { type: "contactInfoProvided", fields },
    enabled: true,
    valueSource: "none",
    value: null,
    currency: null,
    audience: "adAttributed",
    ...overrides,
  }) as never

const phoneSet: ContactInfoChange = {
  infoType: "phone",
  oldValue: null,
  newValue: "+84912345678",
}
const emailSet: ContactInfoChange = {
  infoType: "email",
  oldValue: null,
  newValue: "jane@acme.com",
}

const record = (
  changes: ContactInfoChange[],
  provenance:
    | "customerProvided"
    | "operatorEntered"
    | "providerSynced"
    | "erased" = "customerProvided",
) =>
  recordContactInfoOccurrences(tx, {
    workspaceId: "1",
    contactId: "9",
    changes,
    provenance,
  })

const insertedValues = () =>
  mocks.insertPendingConversionEvent.mock.calls.map(([values]) => values)

beforeEach(() => {
  vi.resetAllMocks()
  mocks.listEnabledByTriggerType.mockResolvedValue([])
  mocks.listAdEligibleInboxesByContacts.mockResolvedValue([
    {
      contactId: "9",
      contactInboxId: "ci-m",
      integrationId: "201",
      channel: "messenger",
    },
  ])
  mocks.existsByContactChannelSourceId.mockResolvedValue(false)
  mocks.findAttributionsByAdReferral.mockResolvedValue([
    { id: "ci-m", referral: { adId: "ad-1" }, integrationId: "201" },
  ])
  mocks.insertPendingConversionEvent.mockImplementation(
    (values: { sourceEventId: string }) =>
      Promise.resolve({ inserted: { id: `row-${values.sourceEventId}` } }),
  )
})

const noQueries = () => {
  expect(mocks.listEnabledByTriggerType).not.toHaveBeenCalled()
  expect(mocks.listAdEligibleInboxesByContacts).not.toHaveBeenCalled()
  expect(mocks.existsByContactChannelSourceId).not.toHaveBeenCalled()
}

describe("queries", () => {
  test("no phone or email change costs zero queries", async () => {
    await expect(record([])).resolves.toEqual([])
    noQueries()
  })

  test.each([
    "providerSynced",
    "erased",
  ] as const)("a %s value costs zero queries", async (provenance) => {
    await expect(record([phoneSet], provenance)).resolves.toEqual([])
    noQueries()
  })

  test.each([
    "customerProvided",
    "operatorEntered",
  ] as const)("a %s change with no rule costs exactly one indexed rule query, on the caller's transaction", async (provenance) => {
    await record([phoneSet, emailSet], provenance)

    expect(mocks.listEnabledByTriggerType).toHaveBeenCalledTimes(1)
    expect(mocks.listEnabledByTriggerType).toHaveBeenCalledWith(
      { workspaceId: "1", triggerType: "contactInfoProvided" },
      tx,
    )
    expect(mocks.listAdEligibleInboxesByContacts).not.toHaveBeenCalled()
    expect(mocks.existsByContactChannelSourceId).not.toHaveBeenCalled()
    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })

  test("a rule that was disabled is not returned and nothing is stored", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([])

    await expect(record([phoneSet])).resolves.toEqual([])
    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })

  test("the inboxes are resolved in one batch and every lookup uses the caller's transaction", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([rule(["phone"])])

    await record([phoneSet])

    expect(mocks.listAdEligibleInboxesByContacts).toHaveBeenCalledTimes(1)
    expect(mocks.listAdEligibleInboxesByContacts).toHaveBeenCalledWith(
      {
        workspaceId: "1",
        contactIds: ["9"],
        unfilteredChannels: new Set(),
      },
      tx,
    )
    expect(mocks.findAttributionsByAdReferral.mock.calls[0]?.[1]).toBe(tx)
    expect(mocks.insertPendingConversionEvent.mock.calls[0]?.[1]).toBe(tx)
  })
})

describe("empty to set", () => {
  test("a phone given to a contact with none stores a pending Lead with the deterministic key", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([rule(["phone"])])

    const stored = await record([phoneSet])

    expect(insertedValues()).toEqual([
      expect.objectContaining({
        workspaceId: "1",
        channel: "messenger",
        integrationMessengerId: "201",
        source: "rule",
        eventType: "lead",
        contactInboxId: "ci-m",
        adId: "ad-1",
        capiStatus: "pending",
        sourceEventId: "rule:r1:contactInfo:phone:ci-m",
        value: null,
        currency: null,
      }),
    ])
    expect(stored).toEqual([{ id: "row-rule:r1:contactInfo:phone:ci-m" }])
  })

  test("changing an existing phone sends nothing", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([rule(["phone"])])

    await record([{ ...phoneSet, oldValue: "+84900000000" }])

    expect(mocks.listAdEligibleInboxesByContacts).not.toHaveBeenCalled()
    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })

  test("an existing email that is not a webchat placeholder is not empty", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([rule(["email"])])

    await record([{ ...emailSet, oldValue: "old@acme.com" }])

    expect(mocks.existsByContactChannelSourceId).toHaveBeenCalledWith(
      { contactId: "9", channel: "webchat", sourceId: "old@acme.com" },
      tx,
    )
    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })

  test("the webchat placeholder email counts as empty, so the first real email fires", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([rule(["email"])])
    mocks.existsByContactChannelSourceId.mockResolvedValue(true)

    await record([{ ...emailSet, oldValue: "guest-conversation-1" }])

    expect(insertedValues()).toEqual([
      expect.objectContaining({
        sourceEventId: "rule:r1:contactInfo:email:ci-m",
      }),
    ])
  })

  test("a phone that replaced another never asks about placeholders", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([rule(["phone"])])

    await record([{ ...phoneSet, oldValue: "+84900000000" }])

    expect(mocks.existsByContactChannelSourceId).not.toHaveBeenCalled()
  })

  test("a rule listens only to its own fields", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([rule(["email"])])

    await record([phoneSet])

    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })

  test("a rule on both fields stores one row per field that was provided", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([rule(["phone", "email"])])

    await record([phoneSet, emailSet])

    expect(insertedValues().map((values) => values.sourceEventId)).toEqual([
      "rule:r1:contactInfo:phone:ci-m",
      "rule:r1:contactInfo:email:ci-m",
    ])
  })

  test("a fixed-value rule snapshots its value", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule(["phone"], {
        eventType: "purchase",
        valueSource: "fixed",
        value: "5",
        currency: "USD",
      }),
    ])

    await record([phoneSet])

    expect(insertedValues()).toEqual([
      expect.objectContaining({
        eventType: "purchase",
        value: "5",
        currency: "USD",
      }),
    ])
  })
})

describe("ad gate and duplicates", () => {
  test("a contact that never came from an ad stores nothing", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([rule(["phone"])])
    mocks.listAdEligibleInboxesByContacts.mockResolvedValue([])

    await expect(record([phoneSet])).resolves.toEqual([])
    expect(mocks.insertPendingConversionEvent).not.toHaveBeenCalled()
  })

  test("a disconnected destination or a repeated key stores nothing new", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([rule(["phone", "email"])])
    mocks.insertPendingConversionEvent
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ inserted: null })

    await expect(record([phoneSet, emailSet])).resolves.toEqual([])
    expect(mocks.insertPendingConversionEvent).toHaveBeenCalledTimes(2)
  })
})

describe("failure", () => {
  test("a failed insert is logged with context and fails the write", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([rule(["phone"])])
    const failure = new Error("constraint")
    mocks.insertPendingConversionEvent.mockRejectedValue(failure)

    await expect(record([phoneSet])).rejects.toBe(failure)
    expect(mocks.error).toHaveBeenCalledWith(
      { err: failure, workspaceId: "1", contactId: "9" },
      expect.any(String),
    )
  })
})
