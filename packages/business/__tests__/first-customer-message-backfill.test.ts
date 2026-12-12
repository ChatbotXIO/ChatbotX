import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  windowEnd: vi.fn(),
  candidates: vi.fn(),
  earliest: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  findFirstCustomerMessageScanWindowEnd: mocks.windowEnd,
  listFirstCustomerMessageCandidates: mocks.candidates,
  createMessageRepository: async () => ({
    findEarliestContactMessages: mocks.earliest,
  }),
}))
const { backfillFirstCustomerMessageBatch } = await import(
  "../src/conversation/first-customer-message-backfill"
)

const runStart = new Date("2026-12-10T00:00:00Z")
const at = (n: number, micros = "000000") =>
  `2026-11-${String(n).padStart(2, "0")}T00:00:00.${micros}Z`
const found = (
  workspaceId: string,
  conversationId: string,
  createdAtText: string,
) => ({
  workspaceId,
  conversationId,
  createdAtText,
})
const write = vi.fn(
  async (props: { rows: { conversationId: string }[] }) => props.rows.length,
)
const run = (overrides = {}) =>
  backfillFirstCustomerMessageBatch(
    { setFirstCustomerMessageIfEarlier: write },
    {
      afterConversationId: null,
      runStart,
      limit: 3,
      scanWindowRows: 10,
      maxWindows: 2,
      statementTimeout: "5000ms",
      ...overrides,
    },
  )

describe("backfillFirstCustomerMessageBatch", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.earliest.mockResolvedValue([])
  })

  test("writes the earliest message of each candidate and counts only the rows the database changed", async () => {
    mocks.windowEnd.mockResolvedValue(null)
    mocks.candidates.mockResolvedValue([
      { id: "1", workspaceId: "w" },
      { id: "2", workspaceId: "w" },
      { id: "3", workspaceId: "w" },
    ])
    mocks.earliest.mockResolvedValue([
      found("w", "1", at(3, "123456")),
      found("w", "2", at(3)),
      found("w", "3", at(2)),
    ])
    // A concurrent writer already fixed row 2: the UPDATE predicate skips it.
    write.mockResolvedValueOnce(2)

    const step = await run()

    expect(write).toHaveBeenCalledOnce()
    expect(write).toHaveBeenCalledWith({
      statementTimeout: "5000ms",
      rows: [
        {
          conversationId: "1",
          firstCustomerMessageAt: at(3, "123456"),
          workspaceId: "w",
        },
        {
          conversationId: "2",
          firstCustomerMessageAt: at(3),
          workspaceId: "w",
        },
        {
          conversationId: "3",
          firstCustomerMessageAt: at(2),
          workspaceId: "w",
        },
      ],
    })
    expect(step).toMatchObject({ candidateCount: 3, changedCount: 2 })
  })

  test("reads the candidates of every workspace of the step in ONE call and writes the whole step in ONE transaction", async () => {
    mocks.windowEnd.mockResolvedValue(null)
    mocks.candidates.mockResolvedValue([
      { id: "1", workspaceId: "a" },
      { id: "2", workspaceId: "b" },
      { id: "3", workspaceId: "a" },
    ])
    mocks.earliest.mockResolvedValue([
      found("a", "1", at(1)),
      found("b", "2", at(2)),
      found("a", "3", at(3)),
    ])

    const step = await run()

    expect(mocks.earliest).toHaveBeenCalledOnce()
    expect(mocks.earliest).toHaveBeenCalledWith({
      workspaces: [
        { workspaceId: "a", conversationIds: ["1", "3"] },
        { workspaceId: "b", conversationIds: ["2"] },
      ],
      statementTimeout: "5000ms",
    })
    expect(write).toHaveBeenCalledOnce()
    expect(write).toHaveBeenCalledWith({
      statementTimeout: "5000ms",
      rows: [
        {
          conversationId: "1",
          firstCustomerMessageAt: at(1),
          workspaceId: "a",
        },
        {
          conversationId: "2",
          firstCustomerMessageAt: at(2),
          workspaceId: "b",
        },
        {
          conversationId: "3",
          firstCustomerMessageAt: at(3),
          workspaceId: "a",
        },
      ],
    })
    expect(step).toMatchObject({ workspaceCount: 2, changedCount: 3 })
  })

  test("passes the run start and the statement timeout to both statements", async () => {
    mocks.windowEnd.mockResolvedValue(null)
    mocks.candidates.mockResolvedValue([])

    await run()

    expect(mocks.candidates).toHaveBeenCalledWith(
      expect.objectContaining({ runStart, statementTimeout: "5000ms" }),
    )
    expect(mocks.windowEnd).toHaveBeenCalledWith({
      afterConversationId: null,
      runStart,
      statementTimeout: "5000ms",
      windowRows: 10,
    })
  })

  test("no candidate: nothing is written and the run ends at the end of the range", async () => {
    mocks.windowEnd.mockResolvedValue(null)
    mocks.candidates.mockResolvedValue([])

    const step = await run({ afterConversationId: "5" })

    expect(write).toHaveBeenCalledWith(expect.objectContaining({ rows: [] }))
    expect(step).toEqual({
      candidateCount: 0,
      changedCount: 0,
      windowCount: 1,
      lastConversationId: "5",
      done: true,
      workspaceCount: 0,
    })
  })

  test("empty windows are walked up to maxWindows, then the step returns at the window end, not done", async () => {
    mocks.windowEnd.mockResolvedValueOnce("10").mockResolvedValueOnce("20")
    mocks.candidates.mockResolvedValue([])

    const step = await run()

    expect(mocks.windowEnd).toHaveBeenCalledTimes(2)
    expect(mocks.candidates).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        afterConversationId: "10",
        upToConversationId: "20",
      }),
    )
    expect(step).toMatchObject({
      windowCount: 2,
      lastConversationId: "20",
      done: false,
    })
  })

  test("a full batch stops on its last candidate inside the window and is not done even at the end of the range", async () => {
    mocks.windowEnd.mockResolvedValue(null)
    mocks.candidates.mockResolvedValue([
      { id: "1", workspaceId: "w" },
      { id: "2", workspaceId: "w" },
      { id: "3", workspaceId: "w" },
    ])

    const step = await run()

    expect(step).toMatchObject({ lastConversationId: "3", done: false })
  })

  test("candidates are topped up across windows to the limit", async () => {
    mocks.windowEnd.mockResolvedValueOnce("10").mockResolvedValueOnce("20")
    mocks.candidates
      .mockResolvedValueOnce([{ id: "4", workspaceId: "w" }])
      .mockResolvedValueOnce([{ id: "14", workspaceId: "w" }])

    const step = await run()

    expect(mocks.candidates).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ limit: 2 }),
    )
    expect(step).toMatchObject({
      candidateCount: 2,
      lastConversationId: "20",
      done: false,
    })
  })

  test("a message read failure propagates so the job is retried", async () => {
    mocks.windowEnd.mockResolvedValue(null)
    mocks.candidates.mockResolvedValue([{ id: "1", workspaceId: "w" }])
    mocks.earliest.mockRejectedValue(new Error("shard down"))

    await expect(run()).rejects.toThrow("shard down")
    expect(write).not.toHaveBeenCalled()
  })

  test("a failed write (a statement timeout) propagates so the job is retried, not skipped", async () => {
    mocks.windowEnd.mockResolvedValue(null)
    mocks.candidates.mockResolvedValue([{ id: "1", workspaceId: "w" }])
    mocks.earliest.mockResolvedValue([found("w", "1", at(1))])
    write.mockRejectedValueOnce(
      new Error("canceling statement due to statement timeout"),
    )

    await expect(run()).rejects.toThrow("statement timeout")
  })
})
