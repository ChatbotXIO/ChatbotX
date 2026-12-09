import { describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  lowQueueAdd: vi.fn(async () => "low-job-id"),
}))

// Mock bullmq's `Queue` so importing the real `queues/low` module never opens
// a socket — only `add()` calls are observed.
vi.mock("bullmq", () => ({
  Queue: class {
    add = mocks.lowQueueAdd
  },
}))

vi.mock("../src/lib/connection", () => ({
  defaultJobOptions: {},
  fakeQueue: { add: vi.fn() },
  getQueueConnection: () => ({}),
  isNoRedisEnv: () => false,
}))

const { enqueueConversationMessageResync, LowJobAction } = await import(
  "../src/queues/low"
)

describe("enqueueConversationMessageResync", () => {
  test("debounces per contact inbox", async () => {
    const data = {
      workspaceId: "w1",
      conversationId: "c1",
      contactId: "ct1",
      contactInboxId: "ci1",
    }

    await enqueueConversationMessageResync(data)

    const [name, payload, opts] = mocks.lowQueueAdd.mock
      .calls[0] as unknown as [
      string,
      unknown,
      {
        delay: number
        deduplication: {
          id: string
          ttl: number
          extend: boolean
          replace: boolean
        }
      },
    ]
    expect(name).toBe(LowJobAction.resyncConversationMessages)
    expect(payload).toEqual({
      type: LowJobAction.resyncConversationMessages,
      data,
    })
    expect(opts.deduplication).toMatchObject({
      id: "inbox-resync-ci1",
      ttl: opts.delay,
      extend: true,
      replace: true,
    })
  })
})
