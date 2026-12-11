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

const {
  enqueueFirstCustomerMessageBackfill,
  firstCustomerMessageBackfillJobId,
  LOW_BULK_PRIORITY,
  LowJobAction,
} = await import("../src/queues/low")

const cutoff = "2026-12-11T00:00:00.000Z"

describe("first customer message backfill job", () => {
  test("one job id per run and cursor position, never containing a colon", () => {
    const start = firstCustomerMessageBackfillJobId({
      cutoff,
      afterConversationId: null,
    })
    const later = firstCustomerMessageBackfillJobId({
      cutoff,
      afterConversationId: "900",
    })
    const otherRun = firstCustomerMessageBackfillJobId({
      cutoff: "2027-01-01T00:00:00.000Z",
      afterConversationId: "900",
    })

    expect(start).not.toContain(":")
    expect(later).not.toContain(":")
    expect(new Set([start, later, otherRun]).size).toBe(3)
    expect(
      firstCustomerMessageBackfillJobId({
        cutoff,
        afterConversationId: "900",
      }),
    ).toBe(later)
  })

  test("queues the cursor behind live work, delayed, retried, and kept after it ends so a stalled run can resume", async () => {
    const cursor = { cutoff, afterConversationId: "900" }

    await enqueueFirstCustomerMessageBackfill(cursor, 2000)

    const [name, payload, opts] = mocks.lowQueueAdd.mock
      .calls[0] as unknown as [
      string,
      unknown,
      Record<string, unknown> & { removeOnFail: { age: number } },
    ]
    expect(name).toBe(LowJobAction.backfillFirstCustomerMessageAt)
    expect(payload).toEqual({
      type: LowJobAction.backfillFirstCustomerMessageAt,
      data: { cursor },
    })
    expect(opts).toMatchObject({
      jobId: firstCustomerMessageBackfillJobId(cursor),
      delay: 2000,
      priority: LOW_BULK_PRIORITY,
      attempts: 3,
    })
    expect(opts.removeOnFail.age).toBeGreaterThan(0)
  })

  test("refuses a cursor whose cutoff is not an ISO timestamp", () => {
    expect(() =>
      enqueueFirstCustomerMessageBackfill({
        cutoff: "yesterday",
        afterConversationId: null,
      }),
    ).toThrow()
  })
})
