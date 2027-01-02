import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockDbUpdate, mockEmitContactInfoUpdated, mockFindEnrichable } =
  vi.hoisted(() => ({
    mockDbUpdate: vi.fn(),
    mockEmitContactInfoUpdated: vi.fn(),
    mockFindEnrichable: vi.fn(),
  }))

vi.mock("@chatbotx.io/database/client", () => ({
  and: vi.fn((...args: unknown[]) => ({ __and: args })),
  db: { update: mockDbUpdate },
  eq: vi.fn((left: unknown, right: unknown) => ({ __eq: [left, right] })),
  findOrFail: vi.fn(),
  inArray: vi.fn(),
  isNull: vi.fn((value: unknown) => ({ __isNull: value })),
  or: vi.fn((...args: unknown[]) => ({ __or: args })),
  sql: vi.fn(),
}))

vi.mock(
  "@chatbotx.io/database/schema",
  async (importOriginal) =>
    await importOriginal<typeof import("@chatbotx.io/database/schema")>(),
)

vi.mock("@chatbotx.io/database/repositories", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@chatbotx.io/database/repositories")>()
  return {
    ...original,
    contactRepository: {
      ...original.contactRepository,
      findEnrichableContactInfo: mockFindEnrichable,
    },
  }
})

vi.mock("@chatbotx.io/event-bus", () => ({ emit: vi.fn() }))
vi.mock("@chatbotx.io/events", () => ({
  emitContactCreated: vi.fn(),
  emitContactInfoUpdated: mockEmitContactInfoUpdated,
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

const { contactService } = await import("../src/contact/service")

describe("contactService.findEnrichableContactInfo", () => {
  const scope = {
    workspaceId: "ws-1",
    inboxId: "inbox-1",
    contactInboxIds: ["ci-1", "ci-2", "ci-3"],
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("asks the repository once, scoped by workspace and inbox", async () => {
    mockFindEnrichable.mockResolvedValue([])

    await contactService.findEnrichableContactInfo(scope)

    expect(mockFindEnrichable).toHaveBeenCalledOnce()
    expect(mockFindEnrichable).toHaveBeenCalledWith(scope)
  })

  test("maps each contact inbox to what it still lacks and drops the complete ones", async () => {
    mockFindEnrichable.mockResolvedValue([
      { contactInboxId: "ci-1", phoneNumber: true, email: false },
      { contactInboxId: "ci-2", phoneNumber: false, email: true },
      { contactInboxId: "ci-3", phoneNumber: false, email: false },
    ])

    const gaps = await contactService.findEnrichableContactInfo(scope)

    expect(gaps).toEqual(
      new Map([
        ["ci-1", { phoneNumber: true, email: false }],
        ["ci-2", { phoneNumber: false, email: true }],
      ]),
    )
  })
})
