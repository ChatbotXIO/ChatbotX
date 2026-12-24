// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listWebhookMessageSubscriptions: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  listWebhookMessageSubscriptions: mocks.listWebhookMessageSubscriptions,
}))
vi.mock("@chatbotx.io/events", () => ({
  MessageSubscriptionCache: class {
    readonly get: (workspaceId: string) => Promise<unknown>
    constructor(load: (workspaceId: string) => Promise<unknown>) {
      this.get = load
    }
  },
}))

const { messageSubscriptionCache, subscribedWebhookIds } = await import(
  "../src/webhook/message-subscriptions"
)

type ByEvent = Parameters<typeof subscribedWebhookIds>[0]

const load = async (): Promise<ByEvent> =>
  (await messageSubscriptionCache.get("ws-1")) as ByEvent

const row = (webhookId: string, value: unknown) => ({ webhookId, value })

describe("message subscription loader", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("precomputes event -> subscriptions across webhooks", async () => {
    mocks.listWebhookMessageSubscriptions.mockResolvedValue([
      row("w1", {
        events: ["received", "sent"],
        inboxScope: "all",
        inboxIds: [],
      }),
      row("w2", {
        events: ["sent"],
        inboxScope: "selected",
        inboxIds: ["101"],
      }),
    ])

    const byEvent = await load()

    expect(mocks.listWebhookMessageSubscriptions).toHaveBeenCalledWith("ws-1")
    expect(byEvent.received?.map((s) => s.webhookId)).toEqual(["w1"])
    expect(byEvent.sent?.map((s) => s.webhookId)).toEqual(["w1", "w2"])
    expect(byEvent.read).toBeUndefined()
  })

  test("a damaged condition is skipped without silencing the other webhooks", async () => {
    mocks.listWebhookMessageSubscriptions.mockResolvedValue([
      row("bad", { events: [], inboxScope: "all", inboxIds: [] }),
      row("w1", { events: ["failed"], inboxScope: "all", inboxIds: [] }),
    ])

    const byEvent = await load()

    expect(byEvent.failed?.map((s) => s.webhookId)).toEqual(["w1"])
  })

  test("no webhooks gives an empty set", async () => {
    mocks.listWebhookMessageSubscriptions.mockResolvedValue([])
    expect(await load()).toEqual({})
  })
})

describe("subscribedWebhookIds", () => {
  const byEvent = async (): Promise<ByEvent> => {
    mocks.listWebhookMessageSubscriptions.mockResolvedValue([
      row("all", { events: ["received"], inboxScope: "all", inboxIds: [] }),
      row("some", {
        events: ["received"],
        inboxScope: "selected",
        inboxIds: ["101", "102"],
      }),
    ])
    return await load()
  }

  test("scope all matches any inbox, including one connected after the webhook was saved", async () => {
    expect(
      subscribedWebhookIds(await byEvent(), "received", "brand-new"),
    ).toEqual(["all"])
  })

  test("scope selected matches only the listed inboxes, even when they are every current inbox", async () => {
    const subscriptions = await byEvent()
    expect(subscribedWebhookIds(subscriptions, "received", "101")).toEqual([
      "all",
      "some",
    ])
    expect(subscribedWebhookIds(subscriptions, "received", "103")).toEqual([
      "all",
    ])
  })

  test("an event nobody selected matches nothing", async () => {
    expect(subscribedWebhookIds(await byEvent(), "read", "101")).toEqual([])
  })
})
