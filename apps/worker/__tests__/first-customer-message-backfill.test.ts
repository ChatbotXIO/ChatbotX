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
} = await import("../src/backfill/first-customer-message-at")

const cutoff = "2026-12-11T00:00:00.000Z"
const cursor = { cutoff, afterConversationId: "900" }
const fullBatch = {
  conversationCount: FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_SIZE,
  changedCount: 17,
  lastConversationId: "1100",
  skippedWorkspaceIds: [] as string[],
}

describe("backfillFirstCustomerMessageAt", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.backfillBatch.mockResolvedValue(fullBatch)
  })

  test("runs one bounded batch of conversations created before the cutoff, after the cursor", async () => {
    await backfillFirstCustomerMessageAt({ cursor })

    expect(mocks.backfillBatch).toHaveBeenCalledWith({
      afterConversationId: "900",
      cutoff: new Date(cutoff),
      limit: FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_SIZE,
    })
  })

  test("a full batch continues after the last conversation it passed, with the same cutoff, after a pause", async () => {
    await backfillFirstCustomerMessageAt({ cursor })

    expect(mocks.enqueue).toHaveBeenCalledWith(
      { cutoff, afterConversationId: "1100" },
      FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_DELAY_MS,
    )
  })

  test("prints the progress of every batch: where it started and ended, what it read and wrote, how long it took", async () => {
    await backfillFirstCustomerMessageAt({ cursor })

    expect(mocks.loggerInfo).toHaveBeenCalledWith(
      {
        cutoff,
        afterConversationId: "900",
        lastConversationId: "1100",
        scannedCount: FIRST_CUSTOMER_MESSAGE_BACKFILL_BATCH_SIZE,
        changedCount: 17,
        elapsedMs: expect.any(Number),
      },
      "firstCustomerMessageAt backfill batch",
    )
  })

  test("a short batch ends the run: nothing is queued", async () => {
    mocks.backfillBatch.mockResolvedValue({
      conversationCount: 3,
      changedCount: 1,
      lastConversationId: "905",
      skippedWorkspaceIds: [],
    })

    await backfillFirstCustomerMessageAt({ cursor })

    expect(mocks.enqueue).not.toHaveBeenCalled()
    expect(mocks.loggerInfo).toHaveBeenCalled()
  })

  test("an empty batch ends the run", async () => {
    mocks.backfillBatch.mockResolvedValue({
      conversationCount: 0,
      changedCount: 0,
      lastConversationId: null,
      skippedWorkspaceIds: [],
    })

    await backfillFirstCustomerMessageAt({ cursor })

    expect(mocks.enqueue).not.toHaveBeenCalled()
  })

  test("frozen workspaces are logged and the run goes on past them", async () => {
    mocks.backfillBatch.mockResolvedValue({
      ...fullBatch,
      skippedWorkspaceIds: ["12"],
    })

    await backfillFirstCustomerMessageAt({ cursor })

    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ skippedWorkspaceIds: ["12"] }),
      expect.any(String),
    )
    expect(mocks.enqueue).toHaveBeenCalledOnce()
  })

  test("a failing batch throws so BullMQ retries it, and queues nothing", async () => {
    mocks.backfillBatch.mockRejectedValue(new Error("shard unavailable"))

    await expect(backfillFirstCustomerMessageAt({ cursor })).rejects.toThrow(
      "shard unavailable",
    )
    expect(mocks.enqueue).not.toHaveBeenCalled()
  })
})
