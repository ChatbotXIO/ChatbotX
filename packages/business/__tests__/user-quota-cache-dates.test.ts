// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findFirstQuota: vi.fn(),
  storeGet: vi.fn(),
  storePut: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  db: {
    query: { userQuotaModel: { findFirst: mocks.findFirstQuota } },
  },
  and: vi.fn(),
  count: vi.fn(),
  countDistinct: vi.fn(),
  eq: vi.fn(),
  gt: vi.fn(),
  inArray: vi.fn(),
  isNull: vi.fn(),
  lte: vi.fn(),
  sql: vi.fn(),
  sum: vi.fn(),
}))

vi.mock("@chatbotx.io/database/schema", () => ({
  contactModel: {},
  inboxModel: {},
  ROOT_TENANT_ID: "1",
  userQuotaModel: {},
  workspaceMacModel: {},
  workspaceMemberModel: {},
  workspaceModel: {},
}))

// The real store serialises with JSON, so a Date comes back as a string.
vi.mock("@chatbotx.io/redis", () => ({
  cacheConnections: { useExisting: vi.fn() },
  distributedStore: {
    get: mocks.storeGet,
    put: (key: string, value: unknown, ttl?: number) =>
      mocks.storePut(key, JSON.parse(JSON.stringify(value)), ttl),
    delete: vi.fn(),
  },
  invalidateCacheByTags: vi.fn(),
}))

vi.mock("../src/logger", () => ({ logger: { warn: vi.fn() } }))

const { userQuotaService, reviveQuotaDates } = await import(
  "../src/user-quota/service"
)

const START = "2026-12-01T00:00:00.000Z"

const dbRow = () => ({
  userId: "u1",
  planStatus: "active",
  botMessagesUsed: 1,
  monthlyBotMessagesPeriodStart: new Date(START),
  periodStart: new Date(START),
  periodEnd: null,
  syncedAt: new Date(START),
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe("userQuotaService.getForUser date fields", () => {
  test("cold cache: the DB row keeps its Date fields", async () => {
    mocks.storeGet.mockResolvedValue(null)
    mocks.findFirstQuota.mockResolvedValue(dbRow())

    const quota = await userQuotaService.getForUser("u1")

    expect(quota?.monthlyBotMessagesPeriodStart).toBeInstanceOf(Date)
    expect(quota?.monthlyBotMessagesPeriodStart?.toISOString()).toBe(START)
  })

  test("hot cache: a JSON round trip still yields Date fields, null stays null", async () => {
    mocks.storeGet.mockResolvedValue(JSON.parse(JSON.stringify(dbRow())))

    const quota = await userQuotaService.getForUser("u1")

    expect(quota?.monthlyBotMessagesPeriodStart).toBeInstanceOf(Date)
    expect(quota?.monthlyBotMessagesPeriodStart?.toISOString()).toBe(START)
    expect(quota?.periodStart).toBeInstanceOf(Date)
    expect(quota?.syncedAt).toBeInstanceOf(Date)
    expect(quota?.periodEnd).toBeNull()
    expect(mocks.findFirstQuota).not.toHaveBeenCalled()
  })

  test("a cache written by the cold path reads back with Date fields", async () => {
    mocks.storeGet.mockResolvedValueOnce(null)
    mocks.findFirstQuota.mockResolvedValue(dbRow())
    await userQuotaService.getForUser("u1")
    const [, cachedJson] = mocks.storePut.mock.calls[0] ?? []

    mocks.storeGet.mockResolvedValueOnce(cachedJson)
    const quota = await userQuotaService.getForUser("u1")

    expect(quota?.monthlyBotMessagesPeriodStart).toBeInstanceOf(Date)
  })
})

describe("reviveQuotaDates", () => {
  test("leaves an unparseable string alone instead of making an Invalid Date", () => {
    const revived = reviveQuotaDates({
      periodStart: "not-a-date",
    } as never)
    expect(revived.periodStart).toBe("not-a-date" as never)
  })
})
