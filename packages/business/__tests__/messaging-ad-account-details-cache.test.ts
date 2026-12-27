import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  runAction: vi.fn(),
}))

vi.mock("@chatbotx.io/integration-facebook-ads", () => ({
  integration: { runAction: mocks.runAction },
}))
vi.mock("../src/integration-facebook-ads/graph-reads", () => ({
  withTokenInvalidation: (_ctx: unknown, run: () => unknown) => run(),
}))
vi.mock("../src/messaging-ads-connection/context", () => ({
  buildMessagingAdsContext: vi.fn(() => Promise.resolve({})),
}))
vi.mock("../src/messaging-ads-connection/graph-cache", () => ({
  currentMessagingAdsGeneration: vi.fn(),
  messagingAdsCacheTag: (scope: string) => scope,
}))
// A cache keyed like the real one: a hit returns what is stored under the exact key, a miss loads.
vi.mock("../src/swr-cache", () => ({
  getOrRevalidate: async (input: {
    key: string
    fetch: () => Promise<unknown>
  }) => {
    if (mocks.store.has(input.key)) {
      return mocks.store.get(input.key)
    }
    const value = await input.fetch()
    mocks.store.set(input.key, value)
    return value
  },
}))

const { getCachedMessagingAdAccountDetails } = await import(
  "../src/messaging-ads-connection/graph-reads"
)

const read = () =>
  getCachedMessagingAdAccountDetails({
    workspaceId: "ws_1",
    channel: "instagram",
    integrationId: "ig_1",
    adAccountId: "act_1",
  })

beforeEach(() => {
  mocks.store.clear()
  mocks.runAction.mockReset()
})

describe("ad account details cache", () => {
  test("an entry cached before hasPaymentMethod existed is never read", async () => {
    // The key the previous release wrote, with the shape it had.
    mocks.store.set("msgads:ad-account-details:ws_1:instagram:ig_1:act_1", {
      id: "act_1",
      currency: "VND",
      accountStatus: 1,
    })
    mocks.runAction.mockResolvedValue({
      id: "act_1",
      currency: "VND",
      accountStatus: 1,
      hasPaymentMethod: true,
    })

    const details = await read()

    expect(mocks.runAction).toHaveBeenCalledTimes(1)
    expect(details.hasPaymentMethod).toBe(true)
  })

  test("an entry cached before userTasks existed is never read", async () => {
    // The v2 key, with the shape it had: no userTasks.
    mocks.store.set("msgads:ad-account-details:v2:ws_1:instagram:ig_1:act_1", {
      id: "act_1",
      currency: "VND",
      accountStatus: 1,
      hasPaymentMethod: false,
    })
    mocks.runAction.mockResolvedValue({
      id: "act_1",
      currency: "VND",
      accountStatus: 1,
      hasPaymentMethod: false,
      userTasks: ["ANALYZE"],
    })

    const details = await read()

    expect(mocks.runAction).toHaveBeenCalledTimes(1)
    expect(details.userTasks).toEqual(["ANALYZE"])
    // Same key shape, next version: the v2 key above is the one the previous build wrote.
    expect(
      mocks.store.has("msgads:ad-account-details:v3:ws_1:instagram:ig_1:act_1"),
    ).toBe(true)
  })
})
