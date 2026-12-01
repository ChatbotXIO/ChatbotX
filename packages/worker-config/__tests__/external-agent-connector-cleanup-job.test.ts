import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  queueAdd: vi.fn(async () => "job-id"),
}))

// Mock bullmq's `Queue` so importing the real default queue never opens a
// socket — only `add()` calls are observed.
vi.mock("bullmq", () => ({
  Queue: class {
    add = mocks.queueAdd
  },
}))

vi.mock("../src/lib/connection", () => ({
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "exponential", delay: 5000 },
  },
  fakeQueue: { add: vi.fn() },
  getRedisConnection: () => ({}),
  getQueueConnection: () => ({}),
  isNoRedisEnv: () => false,
}))

const { DefaultJobAction, enqueueExternalAgentConnectorCleanup } = await import(
  "../src/queues/default"
)

beforeEach(() => {
  vi.clearAllMocks()
})

describe("enqueueExternalAgentConnectorCleanup", () => {
  test("is one job per connector version", async () => {
    await enqueueExternalAgentConnectorCleanup({
      connectorId: "c-1",
      attemptRevision: 3,
    })

    expect(mocks.queueAdd).toHaveBeenCalledWith(
      DefaultJobAction.externalAgentConnectorCleanup,
      {
        type: DefaultJobAction.externalAgentConnectorCleanup,
        data: { connectorId: "c-1", attemptRevision: 3 },
      },
      expect.objectContaining({
        jobId: "ext-agent-cleanup-c-1-3",
      }),
    )
  })
})
