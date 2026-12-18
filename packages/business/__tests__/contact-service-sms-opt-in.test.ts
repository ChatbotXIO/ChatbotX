import { beforeEach, describe, expect, test, vi } from "vitest"

// `setSmsOptIn` is the single consent writer and `findSmsOptIn` the single
// uncached reader. Only three callers may ever write `true` (Set SMS Opt-In
// step, START keyword, public API contact update); a carrier opt-out can only
// write `false`. Every other write path must be unable to set the column, so
// the generic contact writes strip it.

const {
  mockDbUpdate,
  mockDbSelect,
  mockInsert,
  mockLoggerInfo,
  mockWorkspaceFind,
} = vi.hoisted(() => ({
  mockDbUpdate: vi.fn(),
  mockDbSelect: vi.fn(),
  mockInsert: vi.fn(),
  mockLoggerInfo: vi.fn(),
  mockWorkspaceFind: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  and: vi.fn((...args: unknown[]) => ({ __and: args })),
  db: { update: mockDbUpdate, select: mockDbSelect, insert: mockInsert },
  eq: vi.fn((left: unknown, right: unknown) => ({ __eq: [left, right] })),
  findOrFail: vi.fn(),
  inArray: vi.fn(),
  isNull: vi.fn((column: unknown) => ({ __isNull: column })),
  or: vi.fn((...args: unknown[]) => ({ __or: args })),
  sql: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({
    __sql: [[...strings], values],
  })),
}))

vi.mock("@chatbotx.io/database/schema", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/database/schema")>()),
  contactInboxModel: { id: "ci.id", contactId: "ci.contactId" },
  contactModel: {
    id: "contact.id",
    workspaceId: "contact.workspaceId",
    smsOptIn: "contact.smsOptIn",
    phoneNumber: "contact.phoneNumber",
  },
  conversationModel: { id: "conv.id", contactId: "conv.contactId" },
  inboxModel: { id: "inbox.id" },
}))

vi.mock("@chatbotx.io/database/queries", () => ({
  buildContactWhere: vi.fn(),
  contactFilterHasPredicate: vi.fn(),
}))

vi.mock("@chatbotx.io/event-bus", () => ({ emit: vi.fn() }))
vi.mock("@chatbotx.io/events", () => ({
  emitContactCreated: vi.fn(),
  emitContactInfoUpdated: vi.fn(),
}))
vi.mock("@chatbotx.io/filesystem", () => ({ uploadFileFromUrl: vi.fn() }))
vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(),
  withCache: vi.fn(),
}))
vi.mock("@chatbotx.io/analytics", () => ({ macAnalyticsService: {} }))
vi.mock("../src/logger", () => ({
  logger: {
    info: mockLoggerInfo,
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}))
vi.mock("../src/quota-enforcement/service", () => ({
  quotaEnforcementService: {},
}))
vi.mock("../src/user-quota/service", () => ({ userQuotaService: {} }))
vi.mock("../src/workspace/service", () => ({
  workspaceService: { find: mockWorkspaceFind },
}))
vi.mock("../src/workspace-usage/service", () => ({ workspaceUsageService: {} }))
vi.mock("../src/message-cleanup/service", () => ({ messageCleanupService: {} }))

const { contactService } = await import("../src/contact/service")
const { fillableContactKeys } = await import("@chatbotx.io/database/partials")

/** A select chain that resolves to `rows` after `.from().where().limit()`. */
const buildSelectClient = (rows: { smsOptIn: boolean }[]) => {
  const where = vi.fn(() => ({
    limit: vi.fn().mockResolvedValue(rows),
  }))
  const from = vi.fn(() => ({ where }))
  const select = vi.fn(() => ({ from }))
  return { select, from, where }
}

/** An update chain: `.set().where().returning()` resolves to `returningRows`. */
const buildUpdateClient = (returningRows: { id: string }[]) => {
  const returning = vi.fn().mockResolvedValue(returningRows)
  const where = vi.fn(() => ({ returning }))
  const set = vi.fn(() => ({ where }))
  const update = vi.fn(() => ({ set }))
  return { update, set, where, returning }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe("contactService.setSmsOptIn", () => {
  test("returns previous/current and invalidates the contact cache", async () => {
    const reader = buildSelectClient([{ smsOptIn: false }])
    const writer = buildUpdateClient([{ id: "contact-1" }])
    const invalidate = vi
      .spyOn(contactService, "invalidate")
      .mockResolvedValue(undefined)
    const tx = { select: reader.select, update: writer.update } as never

    const result = await contactService.setSmsOptIn(
      {
        workspaceId: "ws-1",
        id: "contact-1",
        value: true,
        source: "flowStep",
      },
      tx,
    )

    expect(result).toEqual({ previous: false, current: true })
    expect(writer.set).toHaveBeenCalledWith({ smsOptIn: true })
    expect(invalidate).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      ids: ["contact-1"],
    })
  })

  test("an unchanged value writes nothing and does not invalidate", async () => {
    const reader = buildSelectClient([{ smsOptIn: true }])
    const writer = buildUpdateClient([])
    const invalidate = vi
      .spyOn(contactService, "invalidate")
      .mockResolvedValue(undefined)
    const tx = { select: reader.select, update: writer.update } as never

    const result = await contactService.setSmsOptIn(
      { workspaceId: "ws-1", id: "contact-1", value: true, source: "keyword" },
      tx,
    )

    expect(result).toEqual({ previous: true, current: true })
    expect(writer.update).not.toHaveBeenCalled()
    expect(invalidate).not.toHaveBeenCalled()
  })

  test("carrierOptOut cannot set true", async () => {
    const writer = buildUpdateClient([])
    const tx = { select: vi.fn(), update: writer.update } as never

    await expect(
      contactService.setSmsOptIn(
        {
          workspaceId: "ws-1",
          id: "contact-1",
          value: true,
          source: "carrierOptOut",
        },
        tx,
      ),
    ).rejects.toThrow(Error)
    expect(writer.update).not.toHaveBeenCalled()
  })

  test("publicApi writes an audit log line with old and new", async () => {
    const reader = buildSelectClient([{ smsOptIn: false }])
    const writer = buildUpdateClient([{ id: "contact-1" }])
    vi.spyOn(contactService, "invalidate").mockResolvedValue(undefined)
    const tx = { select: reader.select, update: writer.update } as never

    await contactService.setSmsOptIn(
      {
        workspaceId: "ws-1",
        id: "contact-1",
        value: true,
        source: "publicApi",
        actor: { apiTokenId: "tok-1" },
      },
      tx,
    )

    expect(mockLoggerInfo).toHaveBeenCalledWith(
      {
        audit: "contact.smsOptIn",
        workspaceId: "ws-1",
        contactId: "contact-1",
        old: false,
        new: true,
        actor: { apiTokenId: "tok-1" },
      },
      "SMS opt-in changed via API",
    )
  })
})

describe("contactService.findSmsOptIn", () => {
  test("is scoped by workspaceId and returns the stored value", async () => {
    const reader = buildSelectClient([{ smsOptIn: true }])
    mockDbSelect.mockImplementation(reader.select)

    await expect(
      contactService.findSmsOptIn({ workspaceId: "ws-1", id: "contact-1" }),
    ).resolves.toBe(true)

    expect(reader.where).toHaveBeenCalledWith({
      __and: [
        { __eq: ["contact.id", "contact-1"] },
        { __eq: ["contact.workspaceId", "ws-1"] },
      ],
    })
  })

  test("is false when the contact is missing", async () => {
    mockDbSelect.mockImplementation(buildSelectClient([]).select)

    await expect(
      contactService.findSmsOptIn({ workspaceId: "ws-1", id: "nope" }),
    ).resolves.toBe(false)
  })
})

describe("smsOptIn can only be written by setSmsOptIn", () => {
  test("fillableContactKeys does not contain smsOptIn", () => {
    expect(fillableContactKeys as readonly string[]).not.toContain("smsOptIn")
  })

  test("contactService.insert ignores a smsOptIn key passed through Record<string, unknown>", async () => {
    const returning = vi.fn().mockResolvedValue([{ id: "c1" }])
    const values = vi.fn(() => ({ returning }))
    mockInsert.mockReturnValue({ values })
    vi.spyOn(contactService, "invalidate").mockResolvedValue(undefined)

    await contactService.insert({
      workspaceId: "ws-1",
      data: { firstName: "Ada", smsOptIn: true } as Record<string, unknown>,
    })

    expect(values).toHaveBeenCalledTimes(1)
    const inserted = (values.mock.calls[0] as unknown[])[0] as Record<
      string,
      unknown
    >
    expect(inserted.firstName).toBe("Ada")
    expect("smsOptIn" in inserted).toBe(false)
  })
})

describe("contactService.optOutSmsByPhone", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  /** A select chain: `.from().where()` resolves to `rows`. */
  const buildCandidateSelect = (
    rows: { id: string; phoneNumber: string | null }[],
  ) => {
    const where = vi.fn().mockResolvedValue(rows)
    const from = vi.fn(() => ({ where }))
    return vi.fn(() => ({ from }))
  }

  test("opts out every opted-in contact with the phone, in any stored format", async () => {
    mockWorkspaceFind.mockResolvedValue({ id: "ws-1", targetCountry: null })
    mockDbSelect.mockImplementation(
      buildCandidateSelect([{ id: "c-1", phoneNumber: "18777804236" }]),
    )
    const client = buildUpdateClient([{ id: "c-1" }])
    mockDbUpdate.mockImplementation(client.update)

    const changed = await contactService.optOutSmsByPhone({
      workspaceId: "ws-1",
      phoneNumber: "+1 (877) 780-4236",
      source: "keyword",
    })

    const { inArray, eq } = await import("@chatbotx.io/database/client")
    expect(inArray).toHaveBeenCalledWith(
      "contact.phoneNumber",
      expect.arrayContaining([
        "+1 (877) 780-4236",
        "18777804236",
        "+18777804236",
        "8777804236",
      ]),
    )
    expect(inArray).toHaveBeenCalledWith("contact.id", ["c-1"])
    // Only rows still opted in flip.
    expect(eq).toHaveBeenCalledWith("contact.smsOptIn", true)
    expect(client.set).toHaveBeenCalledWith({ smsOptIn: false })
    expect(mockDbUpdate).toHaveBeenCalledTimes(1)
    expect(changed).toEqual(["c-1"])
  })

  test("a contact storing the national form in the workspace country is opted out", async () => {
    mockWorkspaceFind.mockResolvedValue({ id: "ws-1", targetCountry: "US" })
    mockDbSelect.mockImplementation(
      buildCandidateSelect([{ id: "c-msgr", phoneNumber: "4155550123" }]),
    )
    const client = buildUpdateClient([{ id: "c-msgr" }])
    mockDbUpdate.mockImplementation(client.update)

    const changed = await contactService.optOutSmsByPhone({
      workspaceId: "ws-1",
      phoneNumber: "+14155550123",
      source: "keyword",
    })

    expect(changed).toEqual(["c-msgr"])
  })

  test("a national form that reads as another number in the workspace country is left alone", async () => {
    mockWorkspaceFind.mockResolvedValue({ id: "ws-1", targetCountry: "VN" })
    mockDbSelect.mockImplementation(
      buildCandidateSelect([{ id: "c-other", phoneNumber: "4155550123" }]),
    )

    const changed = await contactService.optOutSmsByPhone({
      workspaceId: "ws-1",
      phoneNumber: "+14155550123",
      source: "keyword",
    })

    expect(changed).toEqual([])
    expect(mockDbUpdate).not.toHaveBeenCalled()
  })

  test("recordSmsOptOut opts out the contact, then every contact with the phone", async () => {
    const setSmsOptIn = vi
      .spyOn(contactService, "setSmsOptIn")
      .mockResolvedValue({ previous: true, current: false })
    const optOutSmsByPhone = vi
      .spyOn(contactService, "optOutSmsByPhone")
      .mockResolvedValue(["c-2"])

    const changed = await contactService.recordSmsOptOut({
      workspaceId: "ws-1",
      contactId: "c-1",
      phoneNumber: "+18777804236",
      source: "carrierOptOut",
    })

    expect(setSmsOptIn).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "c-1",
      value: false,
      source: "carrierOptOut",
    })
    expect(optOutSmsByPhone).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      phoneNumber: "+18777804236",
      source: "carrierOptOut",
    })
    expect(changed).toEqual(["c-2"])
    setSmsOptIn.mockRestore()
    optOutSmsByPhone.mockRestore()
  })

  test("does nothing for a phone without digits", async () => {
    const changed = await contactService.optOutSmsByPhone({
      workspaceId: "ws-1",
      phoneNumber: "unknown",
      source: "carrierOptOut",
    })

    expect(changed).toEqual([])
    expect(mockDbUpdate).not.toHaveBeenCalled()
  })
})
