import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  triggerQueueAdd: vi.fn(async () => undefined),
  webhookQueueAdd: vi.fn(async () => undefined),
  hasActiveTriggers: vi.fn(async () => true),
  isWorkerContext: vi.fn(() => false),
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  triggerQueue: { add: (...args: unknown[]) => mocks.triggerQueueAdd(...args) },
  webhookQueue: { add: (...args: unknown[]) => mocks.webhookQueueAdd(...args) },
}))
vi.mock("../src/trigger/cache", () => ({
  hasActiveTriggers: (...args: unknown[]) => mocks.hasActiveTriggers(...args),
}))
vi.mock("../src/trigger/context", () => ({
  isWorkerContext: () => mocks.isWorkerContext(),
}))

const { emitLeadReceived } = await import("../src/event-dispatcher")

const metadata = {
  leadId: "9001",
  network: "meta",
  adNetwork: "meta",
  source: "form",
  formId: "f-1",
  adId: "ad-1",
}

describe("emitLeadReceived", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.hasActiveTriggers.mockResolvedValue(true)
    mocks.isWorkerContext.mockReturnValue(false)
  })

  test("queues one trigger job whose id is the lead's event id and carries the contact inbox", async () => {
    await emitLeadReceived("ws-1", "contact-1", metadata, "ci-1")

    expect(mocks.triggerQueueAdd).toHaveBeenCalledTimes(1)
    const [, job, options] = mocks.triggerQueueAdd.mock.calls[0] as [
      string,
      { data: { eventType: string; eventData: Record<string, unknown> } },
      { jobId: string },
    ]
    expect(job.data.eventType).toBe("leadReceived")
    expect(job.data.eventData).toEqual({ ...metadata, contactInboxId: "ci-1" })
    expect(options.jobId).toBe("lead_received-9001")
  })

  test("is let through the worker-context loop guard, because the receipt worker emits it", async () => {
    mocks.isWorkerContext.mockReturnValue(true)

    await emitLeadReceived("ws-1", "contact-1", metadata)

    expect(mocks.triggerQueueAdd).toHaveBeenCalledTimes(1)
  })

  test("never reaches the webhook queue", async () => {
    await emitLeadReceived("ws-1", "contact-1", metadata)

    expect(mocks.webhookQueueAdd).not.toHaveBeenCalled()
  })

  test("queues nothing when no trigger listens", async () => {
    mocks.hasActiveTriggers.mockResolvedValue(false)

    await emitLeadReceived("ws-1", "contact-1", metadata)

    expect(mocks.triggerQueueAdd).not.toHaveBeenCalled()
  })

  test("lets a queue failure reach the caller, which retries the receipt", async () => {
    mocks.triggerQueueAdd.mockRejectedValueOnce(new Error("redis down"))

    await expect(
      emitLeadReceived("ws-1", "contact-1", metadata),
    ).rejects.toThrow("redis down")
  })
})
