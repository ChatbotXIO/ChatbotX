import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ getWaitingCount: vi.fn() }))

vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueIntegrationJob: vi.fn(),
  enqueueIntegrationJobs: vi.fn(),
  IntegrationJobAction: { sendMetaCapiEvent: "sendMetaCapiEvent" },
  integrationQueue: { getWaitingCount: mocks.getWaitingCount },
}))

const { sendQueueHasRoom, SEND_QUEUE_BACKLOG_LIMIT } = await import(
  "../src/meta-conversions/send-queue"
)

beforeEach(() => {
  vi.resetAllMocks()
})

describe("sendQueueHasRoom", () => {
  test("has room up to the limit and none past it, without waiting", async () => {
    mocks.getWaitingCount.mockResolvedValueOnce(SEND_QUEUE_BACKLOG_LIMIT)
    expect(await sendQueueHasRoom()).toBe(true)

    mocks.getWaitingCount.mockResolvedValueOnce(SEND_QUEUE_BACKLOG_LIMIT + 1)
    expect(await sendQueueHasRoom()).toBe(false)
    expect(mocks.getWaitingCount).toHaveBeenCalledTimes(2)
  })

  test("takes a limit of its own", async () => {
    mocks.getWaitingCount.mockResolvedValue(11)

    expect(await sendQueueHasRoom({ limit: 10 })).toBe(false)
    expect(await sendQueueHasRoom({ limit: 11 })).toBe(true)
  })
})
