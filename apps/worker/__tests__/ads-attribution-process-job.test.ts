import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  add: vi.fn().mockResolvedValue(undefined),
  processMessage: vi.fn().mockResolvedValue(undefined),
  recount: vi.fn(),
  recountOrder: vi.fn().mockResolvedValue(undefined),
  recountContactOrders: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  adsAttributionService: {
    processMessage: mocks.processMessage,
    recount: mocks.recount,
  },
  recountOrder: mocks.recountOrder,
  recountContactOrders: mocks.recountContactOrders,
}))
vi.mock("@chatbotx.io/worker-config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/worker-config")>()),
  adsAttributionQueue: { add: mocks.add },
}))

const { processAdsAttributionJob } = await import(
  "../src/ads-attribution/process-job"
)

const recount = {
  workspaceId: "ws-1",
  contactInboxId: "ci-1",
  from: "2026-12-01T00:00:00.000Z",
  to: "2026-12-08T00:00:00.000Z",
}

describe("processAdsAttributionJob", () => {
  beforeEach(() => vi.clearAllMocks())

  test("a message job is materialized", async () => {
    const data = {
      workspaceId: "ws-1",
      contactInboxId: "ci-1",
      messageId: "1",
      messageCreatedAt: "2026-12-01T00:00:00.000Z",
      conversationCandidate: true,
      phone: false,
    }

    await processAdsAttributionJob({ type: "message", data })

    expect(mocks.processMessage).toHaveBeenCalledWith(data)
  })

  test("a full recount page queues the next page from its cursor", async () => {
    const cursor = { createdAt: "2026-12-02T00:00:00.000000Z", id: "9" }
    mocks.recount.mockResolvedValue(cursor)

    await processAdsAttributionJob({ type: "recount", data: recount })

    expect(mocks.add).toHaveBeenCalledWith("recount", {
      type: "recount",
      data: { ...recount, cursor },
    })
  })

  test("the last recount page queues nothing", async () => {
    mocks.recount.mockResolvedValue(null)

    await processAdsAttributionJob({ type: "recount", data: recount })

    expect(mocks.add).not.toHaveBeenCalled()
  })

  test("an order job re-derives that order's fact", async () => {
    const data = { workspaceId: "ws-1", orderId: "9" }

    await processAdsAttributionJob({ type: "order", data })

    expect(mocks.recountOrder).toHaveBeenCalledWith(data)
    expect(mocks.add).not.toHaveBeenCalled()
  })

  test("a full page of a contact's orders queues the next page from its cursor", async () => {
    const data = {
      workspaceId: "ws-1",
      contactId: "c-1",
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-08T00:00:00.000Z",
    }
    mocks.recountContactOrders.mockResolvedValue({ orderId: "50" })

    await processAdsAttributionJob({ type: "contactOrders", data })

    expect(mocks.add).toHaveBeenCalledWith("contactOrders", {
      type: "contactOrders",
      data: { ...data, cursor: { orderId: "50" } },
    })
  })

  test("the last page of a contact's orders queues nothing", async () => {
    mocks.recountContactOrders.mockResolvedValue(null)

    await processAdsAttributionJob({
      type: "contactOrders",
      data: {
        workspaceId: "ws-1",
        contactId: "c-1",
        from: "2026-12-01T00:00:00.000Z",
        to: "2026-12-08T00:00:00.000Z",
      },
    })

    expect(mocks.add).not.toHaveBeenCalled()
  })

  test("a job of an unknown type fails instead of being dropped", async () => {
    await expect(
      processAdsAttributionJob({ type: "other" } as never),
    ).rejects.toThrow("Unknown ads attribution job")
  })
})
