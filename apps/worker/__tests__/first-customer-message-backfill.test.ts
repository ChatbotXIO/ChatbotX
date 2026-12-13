import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  backfillBatch: vi.fn(),
  enqueue: vi.fn(),
  loggerInfo: vi.fn(),
  loggerWarn: vi.fn(),
}))

vi.mock("@chatbotx.io/business", () => ({
  conversationService: {
    backfillFirstCustomerMessageBatch: mocks.backfillBatch,
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  enqueueFirstCustomerMessageBackfill: mocks.enqueue,
}))
vi.mock("../src/lib/logger", () => ({
  logger: { info: mocks.loggerInfo, warn: mocks.loggerWarn },
}))

const {
  backfillFirstCustomerMessageAt,
  FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_DELAY_MS,
  FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_SIZE,
  FIRST_CUSTOMER_MESSAGE_BACKFILL_MAX_WINDOWS,
  FIRST_CUSTOMER_MESSAGE_BACKFILL_SCAN_WINDOW_ROWS,
  FIRST_CUSTOMER_MESSAGE_BACKFILL_STATEMENT_TIMEOUT,
} = await import("../src/backfill/first-customer-message-at")

const runStart = "2026-12-12T00:00:00.000Z"
const cursor = { runStart, afterConversationId: "900" }
const fullBatch = {
  candidateCount: FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_SIZE,
  changedCount: 17,
  windowCount: 3,
  lastConversationId: "1100",
  done: false,
  workspaceCount: 40,
}

describe("backfillFirstCustomerMessageAt", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.backfillBatch.mockResolvedValue(fullBatch)
  })

  test("runs one bounded batch of conversations created before the run start, after the cursor", async () => {
    await backfillFirstCustomerMessageAt({ cursor })

    expect(mocks.backfillBatch).toHaveBeenCalledWith({
      afterConversationId: "900",
      runStart: new Date(runStart),
      limit: FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_SIZE,
      scanWindowRows: FIRST_CUSTOMER_MESSAGE_BACKFILL_SCAN_WINDOW_ROWS,
      maxWindows: FIRST_CUSTOMER_MESSAGE_BACKFILL_MAX_WINDOWS,
      statementTimeout: FIRST_CUSTOMER_MESSAGE_BACKFILL_STATEMENT_TIMEOUT,
    })
  })

  test("a full batch continues after the last conversation it passed, with the same run start, after a pause", async () => {
    await backfillFirstCustomerMessageAt({ cursor })

    expect(mocks.enqueue).toHaveBeenCalledWith(
      { runStart, afterConversationId: "1100" },
      FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_DELAY_MS,
    )
  })

  test("prints one line per step: where it started and ended, what it read and wrote, how long it took", async () => {
    await backfillFirstCustomerMessageAt({ cursor })

    expect(mocks.loggerInfo).toHaveBeenCalledWith(
      {
        runStart,
        afterConversationId: "900",
        lastConversationId: "1100",
        scanWindows: 3,
        candidateCount: FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_SIZE,
        workspaceCount: 40,
        changedCount: 17,
        elapsedMs: expect.any(Number),
      },
      "firstCustomerMessageAt backfill step",
    )
  })

  test("the last step ends the run with a summary and queues nothing", async () => {
    mocks.backfillBatch.mockResolvedValue({
      candidateCount: 3,
      changedCount: 1,
      windowCount: 1,
      lastConversationId: "905",
      done: true,
      workspaceCount: 1,
    })

    await backfillFirstCustomerMessageAt({ cursor })

    expect(mocks.enqueue).not.toHaveBeenCalled()
    expect(mocks.loggerInfo).toHaveBeenCalledWith(
      { runStart, durationMs: expect.any(Number) },
      "firstCustomerMessageAt backfill finished",
    )
  })

  test("a step with no candidate that is not at the end still queues the next window", async () => {
    mocks.backfillBatch.mockResolvedValue({
      candidateCount: 0,
      changedCount: 0,
      windowCount: 10,
      lastConversationId: "5000",
      done: false,
      workspaceCount: 0,
    })

    await backfillFirstCustomerMessageAt({ cursor })

    expect(mocks.enqueue).toHaveBeenCalledWith(
      { runStart, afterConversationId: "5000" },
      FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_DELAY_MS,
    )
  })

  test("a failing batch throws so BullMQ retries it, and queues nothing", async () => {
    mocks.backfillBatch.mockRejectedValue(new Error("shard unavailable"))

    await expect(backfillFirstCustomerMessageAt({ cursor })).rejects.toThrow(
      "shard unavailable",
    )
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })
})
