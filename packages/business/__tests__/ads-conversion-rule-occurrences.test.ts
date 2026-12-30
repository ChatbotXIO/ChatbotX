import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listEnabledByTriggerType: vi.fn(),
  listAdEligibleInboxesByContacts: vi.fn(),
  findAttributionsByContactInboxes: vi.fn(),
  findAttributionsByAdReferral: vi.fn(),
  insertPendingConversionEvents: vi.fn(),
  error: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  adsConversionRuleRepository: {
    listEnabledByTriggerType: mocks.listEnabledByTriggerType,
  },
  contactInboxRepository: {
    listAdEligibleInboxesByContacts: mocks.listAdEligibleInboxesByContacts,
  },
  adsConversionEventRepository: {
    findAttributionsByContactInboxes: mocks.findAttributionsByContactInboxes,
    findAttributionsByAdReferral: mocks.findAttributionsByAdReferral,
  },
}))
vi.mock("../src/ads-conversion/shared", () => ({
  insertPendingConversionEvents: mocks.insertPendingConversionEvents,
}))
vi.mock("../src/logger", () => ({
  logger: { warn: vi.fn(), error: mocks.error, info: vi.fn() },
}))

const { recordRuleOccurrences } = await import(
  "../src/ads-conversion/rule-occurrences"
)
const { occurrenceRuleSourceEventId } = await import(
  "../src/ads-conversion/rule-source-event-id"
)

const tx = { __tx: true } as never

type TriggerOverride = Record<string, unknown>

const rule = (
  id: string,
  trigger: TriggerOverride,
  frequency: "oncePerDay" | "everyOccurrence" = "oncePerDay",
) =>
  ({
    id,
    workspaceId: "1",
    channel: "messenger",
    integrationMessengerId: "201",
    integrationWhatsappId: null,
    integrationInstagramId: null,
    integrationFacebookAdsId: null,
    eventType: "lead",
    trigger,
    enabled: true,
    valueSource: "none",
    value: null,
    currency: null,
    frequency,
    audience: "adAttributed",
  }) as never

const tagRule = (frequency: "oncePerDay" | "everyOccurrence", id = "r1") =>
  rule(id, { type: "tagApplied", tagIds: ["t1"] }, frequency)

const subject = (
  overrides: Partial<{
    occurredAt: Date
    occurrenceId: string
    occurrence: Parameters<
      typeof recordRuleOccurrences
    >[1]["subjects"][number]["occurrence"]
    contactInboxId: string
  }> = {},
) => ({
  contactId: "9",
  occurredAt: new Date("2026-12-04T10:00:00.000Z"),
  occurrenceId: "occ-1",
  occurrence: { type: "tagApplied" as const, tagId: "t1" },
  ...overrides,
})

const record = (subjects: ReturnType<typeof subject>[]) =>
  recordRuleOccurrences(tx, { workspaceId: "1", subjects })

const storedKeys = () =>
  mocks.insertPendingConversionEvents.mock.calls.flatMap(([values]) =>
    values.map((row: { sourceEventId: string }) => row.sourceEventId),
  )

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
  mocks.findAttributionsByAdReferral.mockResolvedValue([
    { id: "ci-m", referral: { adId: "ad-1" }, integrationId: "201" },
  ])
  mocks.insertPendingConversionEvents.mockImplementation(
    (values: { sourceEventId: string }[]) =>
      Promise.resolve(
        values.map((row) => ({ id: `row-${row.sourceEventId}` })),
      ),
  )
})

describe("source event id", () => {
  const base = {
    ruleId: "7",
    attributionId: "ci-m",
    occurredAt: new Date("2026-12-04T23:59:59.000Z"),
  }

  test("oncePerDay is the original key: one per chat per UTC day of the occurrence", () => {
    expect(
      occurrenceRuleSourceEventId({
        ...base,
        frequency: "oncePerDay",
        occurrenceId: "a",
      }),
    ).toBe("rule-7-inbox-ci-m-20261204")
  })

  test("oncePerDay takes the day from the occurrence time: a redelivery after midnight keeps the key", () => {
    const first = occurrenceRuleSourceEventId({
      ...base,
      frequency: "oncePerDay",
      occurrenceId: "a",
    })
    // The same occurrence processed after midnight still carries its own time.
    const redelivered = occurrenceRuleSourceEventId({
      ...base,
      frequency: "oncePerDay",
      occurrenceId: "a",
    })
    const nextDay = occurrenceRuleSourceEventId({
      ...base,
      occurredAt: new Date("2026-12-05T00:00:00.000Z"),
      frequency: "oncePerDay",
      occurrenceId: "b",
    })
    expect(redelivered).toBe(first)
    expect(nextDay).toBe("rule-7-inbox-ci-m-20261205")
  })

  test("everyOccurrence keys on the occurrence id, whatever the day", () => {
    const key = (occurrenceId: string, occurredAt = base.occurredAt) =>
      occurrenceRuleSourceEventId({
        ...base,
        occurredAt,
        frequency: "everyOccurrence",
        occurrenceId,
      })
    expect(key("m1")).toBe("rule-7-inbox-ci-m-occ-m1")
    expect(key("m1", new Date("2030-01-01T00:00:00.000Z"))).toBe(key("m1"))
    expect(key("m2")).not.toBe(key("m1"))
  })
})

describe("what an occurrence costs", () => {
  test("no rule listening: one indexed rule query, nothing else read or written", async () => {
    await expect(record([subject()])).resolves.toEqual([])

    expect(mocks.listEnabledByTriggerType).toHaveBeenCalledTimes(1)
    expect(mocks.listEnabledByTriggerType).toHaveBeenCalledWith(
      { workspaceId: "1", triggerType: "tagApplied" },
      tx,
    )
    expect(mocks.listAdEligibleInboxesByContacts).not.toHaveBeenCalled()
    expect(mocks.insertPendingConversionEvents).not.toHaveBeenCalled()
  })

  test("no occurrence costs no query", async () => {
    await expect(record([])).resolves.toEqual([])
    expect(mocks.listEnabledByTriggerType).not.toHaveBeenCalled()
  })

  test("a rule on another tag matches nothing and reads no chats", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule("r1", { type: "tagApplied", tagIds: ["other"] }),
    ])

    await expect(record([subject()])).resolves.toEqual([])
    expect(mocks.listAdEligibleInboxesByContacts).not.toHaveBeenCalled()
  })

  test("many contacts of one call resolve their chats in one batch and read the rules once per type", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([tagRule("oncePerDay")])
    mocks.listAdEligibleInboxesByContacts.mockResolvedValue([])

    await record([
      subject({ occurrenceId: "a" }),
      { ...subject({ occurrenceId: "b" }), contactId: "10" },
    ])

    expect(mocks.listEnabledByTriggerType).toHaveBeenCalledTimes(1)
    expect(mocks.listAdEligibleInboxesByContacts).toHaveBeenCalledTimes(1)
    expect(mocks.listAdEligibleInboxesByContacts).toHaveBeenCalledWith(
      {
        workspaceId: "1",
        contactIds: ["9", "10"],
        unfilteredChannels: new Set(),
      },
      tx,
    )
  })
})

describe("frequency", () => {
  test("a redelivered occurrence gets the same key: one row whatever the frequency", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      tagRule("oncePerDay", "r1"),
      tagRule("everyOccurrence", "r2"),
    ])

    await record([subject()])
    await record([subject()])

    const keys = storedKeys()
    expect(keys).toHaveLength(4)
    expect(new Set(keys)).toEqual(
      new Set(["rule-r1-inbox-ci-m-20261204", "rule-r2-inbox-ci-m-occ-occ-1"]),
    )
  })

  test("two occurrences the same day: oncePerDay shares a key, everyOccurrence keeps both", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      tagRule("oncePerDay", "r1"),
      tagRule("everyOccurrence", "r2"),
    ])

    await record([
      subject({ occurrenceId: "a" }),
      subject({
        occurrenceId: "b",
        occurredAt: new Date("2026-12-04T22:00:00.000Z"),
      }),
    ])

    const keys = storedKeys()
    expect(keys.filter((key) => key.startsWith("rule-r1-"))).toEqual([
      "rule-r1-inbox-ci-m-20261204",
      "rule-r1-inbox-ci-m-20261204",
    ])
    expect(keys.filter((key) => key.startsWith("rule-r2-"))).toEqual([
      "rule-r2-inbox-ci-m-occ-a",
      "rule-r2-inbox-ci-m-occ-b",
    ])
  })

  test("the day boundary is the occurrence's: 23:59:59 and 00:00:00 UTC are two days", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([tagRule("oncePerDay")])

    await record([
      subject({ occurredAt: new Date("2026-12-04T23:59:59.999Z") }),
      subject({ occurredAt: new Date("2026-12-05T00:00:00.000Z") }),
    ])

    expect(storedKeys()).toEqual([
      "rule-r1-inbox-ci-m-20261204",
      "rule-r1-inbox-ci-m-20261205",
    ])
  })

  test("the row carries the occurrence's time, not the clock of the worker", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([tagRule("oncePerDay")])
    const occurredAt = new Date("2026-01-02T03:04:05.000Z")

    await record([subject({ occurredAt })])

    expect(
      mocks.insertPendingConversionEvents.mock.calls[0]?.[0]?.[0],
    ).toMatchObject({ occurredAt, source: "rule", capiStatus: "pending" })
  })
})

describe("every trigger", () => {
  const cases = [
    {
      name: "tagApplied",
      rule: { type: "tagApplied", tagIds: ["t1"] },
      occurrence: { type: "tagApplied" as const, tagId: "t1" },
      miss: { type: "tagApplied" as const, tagId: "zz" },
    },
    {
      name: "keywordMatched",
      rule: { type: "keywordMatched", automatedResponseIds: ["ar1"] },
      occurrence: {
        type: "keywordMatched" as const,
        automatedResponseId: "ar1",
      },
      miss: {
        type: "keywordMatched" as const,
        automatedResponseId: "zz",
      },
    },
    {
      name: "contactReplied",
      rule: { type: "contactReplied", firstReplyOnly: true },
      occurrence: { type: "contactReplied" as const, isFirstReply: true },
      miss: { type: "contactReplied" as const, isFirstReply: false },
      // A first-reply-only rule is once per chat: it keys on "first", not the message.
      everyOccurrenceKey: "rule-r1-inbox-ci-m-occ-first",
    },
    {
      name: "templateSent",
      rule: { type: "templateSent", templateIds: ["tp1"] },
      occurrence: { type: "templateSent" as const, templateId: "tp1" },
      miss: { type: "templateSent" as const, templateId: "zz" },
    },
  ]

  test.each(
    cases,
  )("$name stores one row per rule, everyOccurrence keyed on the occurrence id", async (c) => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule("r1", c.rule, "everyOccurrence"),
    ])

    await record([subject({ occurrence: c.occurrence, occurrenceId: "m-9" })])

    expect(mocks.listEnabledByTriggerType).toHaveBeenCalledWith(
      { workspaceId: "1", triggerType: c.name },
      tx,
    )
    expect(storedKeys()).toEqual([
      "everyOccurrenceKey" in c
        ? c.everyOccurrenceKey
        : "rule-r1-inbox-ci-m-occ-m-9",
    ])
  })

  test.each(
    cases,
  )("$name ignores an occurrence its rule does not listen to", async (c) => {
    mocks.listEnabledByTriggerType.mockResolvedValue([rule("r1", c.rule)])

    await expect(record([subject({ occurrence: c.miss })])).resolves.toEqual([])
    expect(mocks.insertPendingConversionEvents).not.toHaveBeenCalled()
  })

  test("an order or contact-info rule never matches an occurrence", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      rule("r1", { type: "orderStatus", statuses: ["orderShipped"] }),
      rule("r2", { type: "contactInfoProvided", fields: ["email"] }),
    ])

    await expect(record([subject()])).resolves.toEqual([])
    expect(mocks.insertPendingConversionEvents).not.toHaveBeenCalled()
  })
})

describe("scope", () => {
  test("a chat-scoped occurrence credits only that chat", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([tagRule("oncePerDay")])
    mocks.listAdEligibleInboxesByContacts.mockResolvedValue([
      {
        contactId: "9",
        contactInboxId: "ci-m",
        integrationId: "201",
        channel: "messenger",
      },
      {
        contactId: "9",
        contactInboxId: "ci-other",
        integrationId: "201",
        channel: "messenger",
      },
    ])

    mocks.findAttributionsByAdReferral.mockResolvedValue([
      { id: "ci-other", referral: { adId: "ad-1" }, integrationId: "201" },
    ])

    await record([subject({ contactInboxId: "ci-other" })])

    expect(mocks.findAttributionsByAdReferral).toHaveBeenCalledTimes(1)
    expect(
      mocks.findAttributionsByAdReferral.mock.calls[0]?.[0].contactInboxIds,
    ).toEqual(["ci-other"])
    expect(storedKeys()).toEqual(["rule-r1-inbox-ci-other-20261204"])
  })

  test("a contact that never came from an ad stores nothing", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([tagRule("oncePerDay")])
    mocks.findAttributionsByAdReferral.mockResolvedValue([])

    await expect(record([subject()])).resolves.toEqual([])
  })
})

describe("durability", () => {
  test("a failed store fails the caller's transaction and is logged with its context", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([tagRule("oncePerDay")])
    mocks.insertPendingConversionEvents.mockRejectedValue(new Error("db down"))

    await expect(record([subject()])).rejects.toThrow("db down")
    expect(mocks.error).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "1" }),
      expect.any(String),
    )
  })

  test("an insert collision (a replay) stores no second row and returns nothing to enqueue", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([tagRule("oncePerDay")])
    mocks.insertPendingConversionEvents.mockResolvedValue([])

    await expect(record([subject()])).resolves.toEqual([])
  })

  test("the rows come back so the caller can enqueue them once it committed", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([tagRule("oncePerDay")])

    const stored = await record([subject()])

    expect(stored).toEqual([{ id: "row-rule-r1-inbox-ci-m-20261204" }])
  })
})

describe("a bulk occurrence (many contacts in one call)", () => {
  const CONTACTS = 40
  const whatsappRule = () =>
    ({
      ...(rule("rw", { type: "tagApplied", tagIds: ["t1"] }) as object),
      channel: "whatsapp",
      integrationMessengerId: null,
      integrationWhatsappId: "301",
    }) as never

  const arrange = () => {
    const contactIds = Array.from({ length: CONTACTS }, (_, i) => `c${i}`)
    mocks.listEnabledByTriggerType.mockResolvedValue([
      tagRule("oncePerDay"),
      whatsappRule(),
    ])
    mocks.listAdEligibleInboxesByContacts.mockResolvedValue(
      contactIds.flatMap((contactId) => [
        {
          contactId,
          contactInboxId: `m-${contactId}`,
          integrationId: "201",
          channel: "messenger",
        },
        {
          contactId,
          contactInboxId: `w-${contactId}`,
          integrationId: "301",
          channel: "whatsapp",
        },
      ]),
    )
    mocks.findAttributionsByAdReferral.mockResolvedValue(
      contactIds.map((contactId) => ({
        id: `m-${contactId}`,
        referral: { adId: "ad-1" },
        integrationId: "201",
      })),
    )
    mocks.findAttributionsByContactInboxes.mockResolvedValue(
      contactIds.map((contactId) => ({
        id: `w-${contactId}`,
        referral: { ctwaClid: "click-1", adId: "ad-2" },
        wabaId: "waba-1",
        integrationId: "301",
      })),
    )
    return contactIds
  }

  test("reads the attribution once per channel and stores every row in one batch, whatever the number of contacts", async () => {
    const contactIds = arrange()

    const stored = await record(
      contactIds.map((contactId) =>
        subject({ occurrenceId: `occ-${contactId}`, contactId } as never),
      ),
    )

    expect(mocks.listAdEligibleInboxesByContacts).toHaveBeenCalledTimes(1)
    expect(mocks.findAttributionsByAdReferral).toHaveBeenCalledTimes(1)
    expect(mocks.findAttributionsByContactInboxes).toHaveBeenCalledTimes(1)
    expect(mocks.insertPendingConversionEvents).toHaveBeenCalledTimes(1)
    expect(stored).toHaveLength(CONTACTS * 2)
  })

  test("the attribution lookups name every candidate chat of their channel", async () => {
    const contactIds = arrange()

    await record(
      contactIds.map((contactId) =>
        subject({ occurrenceId: `occ-${contactId}`, contactId } as never),
      ),
    )

    expect(
      mocks.findAttributionsByAdReferral.mock.calls[0]?.[0].contactInboxIds,
    ).toHaveLength(CONTACTS)
    expect(
      mocks.findAttributionsByContactInboxes.mock.calls[0]?.[0].contactInboxIds,
    ).toHaveLength(CONTACTS)
  })

  test("a WhatsApp chat whose click has no WABA, or that another integration owns, is not credited", async () => {
    arrange()
    mocks.findAttributionsByContactInboxes.mockResolvedValue([
      {
        id: "w-c0",
        referral: { ctwaClid: "click-1" },
        wabaId: "",
        integrationId: "301",
      },
      {
        id: "w-c1",
        referral: { ctwaClid: "click-1" },
        wabaId: "waba-1",
        integrationId: "999",
      },
    ])

    const stored = await record([
      subject({ occurrenceId: "a", contactId: "c0" } as never),
      subject({ occurrenceId: "b", contactId: "c1" } as never),
    ])

    expect(stored.map((row: { id: string }) => row.id)).toEqual([
      "row-rule-r1-inbox-m-c0-20261204",
      "row-rule-r1-inbox-m-c1-20261204",
    ])
  })
})

describe("a first-reply-only rule fires once per chat, whatever the frequency", () => {
  const reply = (occurrenceId: string) =>
    subject({
      occurrenceId,
      occurrence: { type: "contactReplied" as const, isFirstReply: true },
    })
  const firstReplyRule = (
    frequency: "oncePerDay" | "everyOccurrence",
    firstReplyOnly = true,
  ) => rule("r1", { type: "contactReplied", firstReplyOnly }, frequency)

  test("two comments of a contact that never wrote share one key under everyOccurrence", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      firstReplyRule("everyOccurrence"),
    ])

    await record([reply("comment-1"), reply("comment-2")])

    expect(storedKeys()).toEqual([
      "rule-r1-inbox-ci-m-occ-first",
      "rule-r1-inbox-ci-m-occ-first",
    ])
  })

  test("two first messages handled at once collide into the same key", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      firstReplyRule("everyOccurrence"),
    ])

    await record([reply("msg-a")])
    await record([reply("msg-b")])

    expect(new Set(storedKeys()).size).toBe(1)
  })

  test("a rule on every reply still keys each message on its own id", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      firstReplyRule("everyOccurrence", false),
    ])

    await record([reply("msg-a"), reply("msg-b")])

    expect(storedKeys()).toEqual([
      "rule-r1-inbox-ci-m-occ-msg-a",
      "rule-r1-inbox-ci-m-occ-msg-b",
    ])
  })

  test("oncePerDay keeps its per-day key, byte-identical to the original", async () => {
    mocks.listEnabledByTriggerType.mockResolvedValue([
      firstReplyRule("oncePerDay"),
    ])

    await record([reply("msg-a")])

    expect(storedKeys()).toEqual(["rule-r1-inbox-ci-m-20261204"])
  })
})
