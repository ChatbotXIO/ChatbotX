import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  dbUpdate: vi.fn(),
  dbTransaction: vi.fn(),
  record: vi.fn(),
  enqueue: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  and: vi.fn(),
  db: { update: mocks.dbUpdate, transaction: mocks.dbTransaction },
  eq: vi.fn(),
  findOrFail: vi.fn(),
  inArray: vi.fn(),
}))
vi.mock("@chatbotx.io/database/schema", async (importOriginal) =>
  importOriginal<typeof import("@chatbotx.io/database/schema")>(),
)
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
vi.mock("../src/quota-enforcement/service", () => ({
  quotaEnforcementService: {},
}))
vi.mock("../src/user-quota/service", () => ({ userQuotaService: {} }))
vi.mock("../src/workspace/service", () => ({ workspaceService: {} }))
vi.mock("../src/ads-conversion/service", () => ({
  adsConversionService: {
    recordContactInfoOccurrences: mocks.record,
    enqueuePendingConversionEvents: mocks.enqueue,
  },
}))

const { contactService } = await import("../src/contact/service")

const CTX = { workspaceId: "1", id: "9" }
const txClient = { update: mocks.dbUpdate }
const callerTx = { update: mocks.dbUpdate, __callerTx: true }

const stored = (overrides: Record<string, unknown> = {}) => ({
  id: "9",
  workspaceId: "1",
  phoneNumber: null,
  email: null,
  firstName: null,
  ...overrides,
})

const updatingTo = (row: Record<string, unknown>) => {
  const returning = vi.fn().mockResolvedValue([row])
  mocks.dbUpdate.mockReturnValue({
    set: vi.fn(() => ({ where: vi.fn(() => ({ returning })) })),
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(contactService, "invalidate").mockResolvedValue(undefined)
  vi.spyOn(contactService, "findByIdOrFail").mockResolvedValue(
    stored() as never,
  )
  mocks.dbTransaction.mockImplementation((work: (tx: unknown) => unknown) =>
    work(txClient),
  )
  mocks.record.mockResolvedValue([])
})

describe("updateWithInfo", () => {
  test.each([
    "customerProvided",
    "operatorEntered",
  ] as const)("%s: a phone given to a contact with none is recorded in the write's transaction", async (provenance) => {
    updatingTo(stored({ phoneNumber: "+84912345678" }))

    await contactService.updateWithInfo(
      CTX,
      { phoneNumber: "+84912345678" },
      provenance,
    )

    expect(mocks.dbTransaction).toHaveBeenCalledOnce()
    expect(mocks.record).toHaveBeenCalledExactlyOnceWith(txClient, {
      workspaceId: "1",
      contactId: "9",
      changes: [
        { infoType: "phone", oldValue: null, newValue: "+84912345678" },
      ],
      provenance,
    })
  })

  test.each([
    "providerSynced",
    "erased",
  ] as const)("%s: no transaction and no occurrence", async (provenance) => {
    updatingTo(stored({ phoneNumber: "+84912345678" }))

    await contactService.updateWithInfo(
      CTX,
      { phoneNumber: "+84912345678" },
      provenance,
    )

    expect(mocks.dbTransaction).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })

  test("clearing the phone is never an occurrence", async () => {
    vi.spyOn(contactService, "findByIdOrFail").mockResolvedValue(
      stored({ phoneNumber: "+84912345678" }) as never,
    )
    updatingTo(stored())

    await contactService.updateWithInfo(
      CTX,
      { phoneNumber: null },
      "operatorEntered",
    )

    expect(mocks.dbTransaction).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })

  test("inside a caller's transaction the occurrence joins it", async () => {
    updatingTo(stored({ email: "jane@acme.com" }))

    await contactService.updateWithInfo(
      CTX,
      { email: "jane@acme.com" },
      "customerProvided",
      callerTx as never,
    )

    expect(mocks.dbTransaction).not.toHaveBeenCalled()
    expect(mocks.record).toHaveBeenCalledWith(
      callerTx,
      expect.objectContaining({ provenance: "customerProvided" }),
    )
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("the new occurrences are enqueued once the transaction committed", async () => {
    updatingTo(stored({ phoneNumber: "+84912345678" }))
    mocks.record.mockResolvedValue([{ id: "e1", workspaceId: "1" }])

    await contactService.updateWithInfo(
      CTX,
      { phoneNumber: "+84912345678" },
      "customerProvided",
    )

    expect(mocks.enqueue).toHaveBeenCalledExactlyOnceWith([
      { id: "e1", workspaceId: "1" },
    ])
  })
})

describe("update (a profile write)", () => {
  test("never opens the core or records anything", async () => {
    updatingTo(stored({ firstName: "Ada" }))

    await contactService.update(CTX, { firstName: "Ada" })

    expect(mocks.dbTransaction).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })
})

describe("rich system fields", () => {
  const spy = () =>
    vi
      .spyOn(contactService, "updateWithInfo")
      .mockResolvedValue(stored() as never)

  test("setRichSystemFieldByKey passes the caller's provenance", async () => {
    const write = spy()

    await contactService.setRichSystemFieldByKey({
      workspaceId: "1",
      contactId: "9",
      fieldName: "phone",
      value: "+84912345678",
      provenance: "customerProvided",
    })

    expect(write).toHaveBeenCalledWith(
      CTX,
      { phoneNumber: "+84912345678" },
      "customerProvided",
      expect.anything(),
      undefined,
    )
  })

  test("applyRichSystemFields passes the caller's provenance", async () => {
    const write = spy()

    await contactService.applyRichSystemFields({
      workspaceId: "1",
      contactId: "9",
      fields: { email: "jane@acme.com" },
      provenance: "customerProvided",
    })

    expect(write).toHaveBeenCalledWith(
      CTX,
      { email: "jane@acme.com" },
      "customerProvided",
      expect.anything(),
    )
  })

  test("unsetRichSystemFieldByKey is an erasure and never an occurrence", async () => {
    const write = spy()

    await contactService.unsetRichSystemFieldByKey({
      workspaceId: "1",
      contactId: "9",
      fieldName: "email",
    })

    expect(write).toHaveBeenCalledWith(
      CTX,
      { email: null },
      "erased",
      expect.anything(),
    )
  })
})
