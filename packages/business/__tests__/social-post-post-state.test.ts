import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listTargetStates: vi.fn(),
  lockPost: vi.fn(),
  setPostStatus: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  socialPostPublishRepository: {
    listTargetStates: mocks.listTargetStates,
    lockPost: mocks.lockPost,
    setPostStatus: mocks.setPostStatus,
  },
}))

const { recomputePostInTx } = await import("../src/social-post/post-state")

const NOW = new Date("2026-12-11T10:00:00Z")
const tx = {} as never
const state = (
  status: string,
  nextAttemptAt: Date | null,
  attemptCount = 0,
) => ({ attemptCount, nextAttemptAt, status })
const storedStatus = () => mocks.setPostStatus.mock.calls[0]?.[0].status

describe("recomputePostInTx", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.lockPost.mockResolvedValue({ status: "publishing" })
  })

  test("reads the targets once and sends a post whose every destination came back to draft to draft", async () => {
    mocks.listTargetStates.mockResolvedValue([
      state("pending", null),
      state("pending", null),
    ])

    await recomputePostInTx(tx, "p1", "ws-1", NOW)

    expect(mocks.listTargetStates).toHaveBeenCalledTimes(1)
    expect(storedStatus()).toBe("draft")
  })

  test("a destination waiting for its own future time, never tried, makes the post scheduled", async () => {
    mocks.listTargetStates.mockResolvedValue([
      state("published", null),
      state("pending", new Date(NOW.getTime() + 60_000)),
    ])

    await recomputePostInTx(tx, "p1", "ws-1", NOW)

    expect(storedStatus()).toBe("scheduled")
  })

  test("a future retry (already tried) is not a schedule: the post keeps publishing", async () => {
    mocks.listTargetStates.mockResolvedValue([
      state("published", null),
      state("pending", new Date(NOW.getTime() + 60_000), 1),
    ])

    await recomputePostInTx(tx, "p1", "ws-1", NOW)

    expect(storedStatus()).toBe("publishing")
  })

  test("a destination sent back after another was published leaves the post final, not a draft", async () => {
    mocks.listTargetStates.mockResolvedValue([
      state("published", null),
      state("pending", null),
    ])

    await recomputePostInTx(tx, "p1", "ws-1", NOW)

    expect(storedStatus()).toBe("partiallyPublished")
  })
})
