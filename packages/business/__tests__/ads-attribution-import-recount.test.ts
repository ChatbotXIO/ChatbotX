import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  bulkCreate: vi.fn(),
  enqueueRecount: vi.fn(),
  enrichIfNull: vi.fn(),
  invalidateAfterCommittedWrite: vi.fn(),
  findManyBySourceIds: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  describeDatabaseError: () => "",
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  contactRepository: { enrichIfNull: mocks.enrichIfNull },
  createMessageRepository: async () => ({
    bulkCreate: mocks.bulkCreate,
    findManyBySourceIds: mocks.findManyBySourceIds,
  }),
}))
vi.mock("../src/ads-attribution/recount-enqueue", () => ({
  enqueueAdsAttributionRecount: mocks.enqueueRecount,
}))
vi.mock("../src/contact/service", () => ({
  contactService: {
    invalidateAfterCommittedWrite: mocks.invalidateAfterCommittedWrite,
  },
}))
vi.mock("../src/contact-inbox/service", () => ({ contactInboxService: {} }))
vi.mock("../src/conversation/service", () => ({ conversationService: {} }))
vi.mock("../src/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

const { bulkImportMessages } = await import(
  "../src/coexist/historical-message-import"
)

const DAY_MS = 24 * 60 * 60 * 1000
const OLDEST = new Date("2026-06-01T10:00:00.000Z")
const NEWEST = new Date("2026-06-03T10:00:00.000Z")

const message = (sourceId: string, createdAt: Date) => ({
  sourceId,
  text: "hi",
  messageType: "incoming" as const,
  contentType: "text" as const,
  createdAt,
  attachments: [],
})

const importChunk = (sourceIds: [string, Date][]) =>
  bulkImportMessages({
    workspaceId: "ws-1",
    runId: "run-1",
    contactInboxId: "ci-1",
    contactId: "contact-1",
    conversationId: "conv-1",
    messages: sourceIds.map(([id, at]) => message(id, at)),
  })

describe("bulkImportMessages ad attribution recount", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findManyBySourceIds.mockResolvedValue([])
    mocks.bulkCreate.mockImplementation(
      async (inputs: { id: string; sourceId: string }[]) =>
        inputs.map(({ id, sourceId }) => ({ id, sourceId })),
    )
  })

  test("a stored chunk asks for a recount from its oldest message to 7 days after its newest", async () => {
    await importChunk([
      ["a", NEWEST],
      ["b", OLDEST],
    ])

    expect(mocks.enqueueRecount).toHaveBeenCalledTimes(1)
    expect(mocks.enqueueRecount).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
      from: OLDEST,
      to: new Date(NEWEST.getTime() + 7 * DAY_MS),
    })
  })

  test("an undated chunk asks for a recount covering its stored times", async () => {
    const before = Date.now()
    await bulkImportMessages({
      workspaceId: "ws-1",
      runId: "run-1",
      contactInboxId: "ci-1",
      contactId: "contact-1",
      conversationId: "conv-1",
      messages: [message("a", new Date(Number.NaN))],
    })

    const [call] = mocks.enqueueRecount.mock.calls[0] ?? []
    expect(call.from.getTime()).toBeGreaterThanOrEqual(before)
    expect(call.to.getTime() - call.from.getTime()).toBe(7 * DAY_MS)
  })

  test("a chunk that stored nothing asks for no recount", async () => {
    mocks.bulkCreate.mockResolvedValue([])

    await importChunk([["a", OLDEST]])

    expect(mocks.enqueueRecount).not.toHaveBeenCalled()
  })
})

describe("bulkImportMessages contact enrichment", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findManyBySourceIds.mockResolvedValue([])
    mocks.bulkCreate.mockImplementation(
      async (inputs: { id: string; sourceId: string }[]) =>
        inputs.map(({ id, sourceId }) => ({ id, sourceId })),
    )
    mocks.invalidateAfterCommittedWrite.mockResolvedValue(undefined)
  })

  const importWithEnrichment = (contactEnrichment: {
    phoneNumber?: string
    email?: string
  }) =>
    bulkImportMessages({
      workspaceId: "ws-1",
      runId: "run-1",
      contactInboxId: "ci-1",
      contactId: "contact-1",
      conversationId: "conv-1",
      messages: [message("a", NEWEST)],
      contactEnrichment,
    })

  test("a row the enrichment changed drops that contact's cache once", async () => {
    mocks.enrichIfNull.mockResolvedValue(true)

    await importWithEnrichment({ email: "a@b.co" })

    expect(mocks.enrichIfNull).toHaveBeenCalledWith({
      contactId: "contact-1",
      phoneNumber: undefined,
      email: "a@b.co",
    })
    expect(mocks.invalidateAfterCommittedWrite).toHaveBeenCalledOnce()
    expect(mocks.invalidateAfterCommittedWrite).toHaveBeenCalledWith({
      workspaceId: "ws-1",
      id: "contact-1",
    })
  })

  test("a row the enrichment left as it was drops no cache", async () => {
    mocks.enrichIfNull.mockResolvedValue(false)

    await importWithEnrichment({ email: "a@b.co" })

    expect(mocks.enrichIfNull).toHaveBeenCalledOnce()
    expect(mocks.invalidateAfterCommittedWrite).not.toHaveBeenCalled()
  })

  test("nothing found means no enrichment statement and no cache drop", async () => {
    await importWithEnrichment({})

    expect(mocks.enrichIfNull).not.toHaveBeenCalled()
    expect(mocks.invalidateAfterCommittedWrite).not.toHaveBeenCalled()
  })
})
