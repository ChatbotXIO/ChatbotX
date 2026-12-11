import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listByWorkspace: vi.fn(),
  listTargets: vi.fn(),
  serviceGet: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({ db: {} }))
vi.mock("@chatbotx.io/database/repositories", () => ({
  socialPostAiSeriesRepository: { listByWorkspace: mocks.listByWorkspace },
  socialPostPublishRepository: {},
  socialPostRecurrenceRepository: {},
  socialPostRepository: { listTargets: mocks.listTargets },
}))
vi.mock("../src/social-post/service", () => ({
  IDEMPOTENCY_KEY_CONFLICT_CODE: "socialPostKeyConflict",
  socialPostService: { get: mocks.serviceGet },
}))

const { aiSeriesService } = await import("../src/social-post/ai-series.service")

const row = (id: string, socialPostId: string) => ({
  accountedThroughAt: new Date("2026-12-01T00:00:00Z"),
  aiSchedule: { kind: "daily", time: "09:00" },
  aiTopic: "Coffee tips",
  endedAt: null,
  id,
  mode: "ai",
  nextRunAt: new Date("2026-12-02T02:00:00Z"),
  pausedAt: null,
  rule: { timezone: "Asia/Ho_Chi_Minh" },
  socialPostId,
  workspaceId: "w1",
})

beforeEach(() => {
  for (const mock of Object.values(mocks)) {
    mock.mockReset()
  }
})

describe("aiSeriesService.list", () => {
  test("returns one page with a cursor and reads the destinations of the page in one query", async () => {
    mocks.listByWorkspace.mockResolvedValue([
      row("30", "p30"),
      row("20", "p20"),
      row("10", "p10"),
    ])
    mocks.listTargets.mockResolvedValue([
      { destinationId: "d1", socialPostId: "p30" },
      { destinationId: "d2", socialPostId: "p30" },
      { destinationId: "d3", socialPostId: "p20" },
    ])

    const page = await aiSeriesService.list({ limit: 2, workspaceId: "w1" })

    expect(mocks.listByWorkspace).toHaveBeenCalledWith({
      cursor: undefined,
      limit: 3,
      workspaceId: "w1",
    })
    expect(page.items.map((item) => item.id)).toEqual(["30", "20"])
    expect(page.items.map((item) => item.destinationIds)).toEqual([
      ["d1", "d2"],
      ["d3"],
    ])
    expect(page.nextCursor).toBe("20")
    expect(mocks.listTargets).toHaveBeenCalledTimes(1)
    expect(mocks.serviceGet).not.toHaveBeenCalled()
  })

  test("has no cursor on the last page and passes the cursor on", async () => {
    mocks.listByWorkspace.mockResolvedValue([row("10", "p10")])
    mocks.listTargets.mockResolvedValue([])

    const page = await aiSeriesService.list({
      cursor: "20",
      limit: 2,
      workspaceId: "w1",
    })

    expect(mocks.listByWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: "20" }),
    )
    expect(page.nextCursor).toBeUndefined()
  })
})
