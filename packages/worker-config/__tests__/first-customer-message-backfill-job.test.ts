import { describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  lowQueueAdd: vi.fn(async () => "low-job-id"),
  lowQueueAddBulk: vi.fn(async () => []),
}))

// Mock bullmq's `Queue` so importing the real `queues/low` module never opens
// a socket — only `add()` calls are observed.
vi.mock("bullmq", () => ({
  Queue: class {
    add = mocks.lowQueueAdd
    addBulk = mocks.lowQueueAddBulk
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

const runStart = "2026-12-12T00:00:00.000Z"

describe("first customer message backfill job", () => {
  test("one exact job id per run and cursor position", () => {
    expect(
      firstCustomerMessageBackfillJobId({
        runStart,
        afterConversationId: null,
      }),
    ).toBe("first-customer-message-backfill-1797033600000-start")
    expect(
      firstCustomerMessageBackfillJobId({
        runStart,
        afterConversationId: "900",
      }),
    ).toBe("first-customer-message-backfill-1797033600000-900")
    // Another run (start time) never collides with an earlier run's ids.
    expect(
      firstCustomerMessageBackfillJobId({
        runStart: "2027-01-01T00:00:00.000Z",
        afterConversationId: "900",
      }),
    ).toBe("first-customer-message-backfill-1798761600000-900")
  })

  test("queues the cursor behind live work, delayed, retried, and kept after it ends so a stalled run can resume", async () => {
    const cursor = { runStart, afterConversationId: "900" }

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

  test("refuses a cursor whose run start is not an ISO timestamp", () => {
    expect(() =>
      enqueueFirstCustomerMessageBackfill({
        runStart: "now",
        afterConversationId: null,
      }),
    ).toThrow()
  })

  test.each([
    ["a position that is not digits", { afterConversationId: "12a" }],
    ["a position of 19 digits", { afterConversationId: "1000000000000000000" }],
    ["an empty position", { afterConversationId: "" }],
  ])("refuses a cursor with %s", (_name, overrides) => {
    expect(() =>
      enqueueFirstCustomerMessageBackfill({
        runStart: "2026-12-12T10:00:00.000Z",
        afterConversationId: null,
        ...overrides,
      }),
    ).toThrow()
  })

  test("accepts a position of up to 18 digits", () => {
    expect(() =>
      enqueueFirstCustomerMessageBackfill({
        runStart: "2026-12-12T10:00:00.000Z",
        afterConversationId: "41464627200016",
      }),
    ).not.toThrow()
  })
})
