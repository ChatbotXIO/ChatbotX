import { beforeEach, describe, expect, test, vi } from "vitest"

const state = vi.hoisted(() => ({
  claimNextItem: vi.fn(),
  enqueueNext: vi.fn(),
  failAbandonedItems: vi.fn(),
  failItem: vi.fn(),
  finishDrafting: vi.fn(),
  releaseDrafting: vi.fn(),
  releaseItem: vi.fn(),
  renewDraftingLease: vi.fn(),
  writeItemDraft: vi.fn(),
}))

vi.mock("@chatbotx.io/business", async () => {
  const actual = await vi.importActual<typeof import("@chatbotx.io/business")>(
    "@chatbotx.io/business",
  )
  return {
    ...actual,
    socialPostPlanDraftService: {
      claimNextItem: state.claimNextItem,
      failAbandonedItems: state.failAbandonedItems,
      failItem: state.failItem,
      releaseItem: state.releaseItem,
      writeItemDraft: state.writeItemDraft,
    },
    socialPostPlanService: {
      finishDrafting: state.finishDrafting,
      releaseDrafting: state.releaseDrafting,
      renewDraftingLease: state.renewDraftingLease,
    },
  }
})
vi.mock("../src/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}))

const { PostAiProviderFailure } = await import("@chatbotx.io/business")
const { ChatbotXException } = await import("@chatbotx.io/business/errors")
const { runWritePlanDraftsStep } = await import(
  "../src/post-studio/handlers/write-plan-drafts"
)
const { writePlanDraftsJobId } = await import("@chatbotx.io/worker-config")

const data = {
  createdVia: "api" as const,
  jobId: "plan-1",
  workspaceId: "ws-1",
}
const claim = (id: string, attempt = 1) => ({
  attempt,
  id,
  ideaId: `idea-${id}`,
  planId: "plan-1",
  workspaceId: "ws-1",
})
const deps = { enqueueNext: state.enqueueNext, prepare: vi.fn() }
const limited = (code: string) => new ChatbotXException("slow", code, 429)

beforeEach(() => {
  vi.resetAllMocks()
  state.renewDraftingLease.mockResolvedValue(true)
  state.writeItemDraft.mockResolvedValue(true)
  state.failItem.mockResolvedValue(true)
  state.releaseItem.mockResolvedValue(true)
  state.failAbandonedItems.mockResolvedValue(0)
  state.finishDrafting.mockResolvedValue(true)
  state.enqueueNext.mockResolvedValue(undefined)
})

describe("runWritePlanDraftsStep: one step writes one line", () => {
  test("claims one line, writes it and queues the next step, however many lines are left", async () => {
    state.claimNextItem.mockResolvedValue(claim("a"))

    await runWritePlanDraftsStep(data, deps)

    // The step ends after one line: the worker slot goes back to the queue,
    // so a media job queued meanwhile runs before the next step.
    expect(state.claimNextItem).toHaveBeenCalledOnce()
    expect(state.writeItemDraft).toHaveBeenCalledOnce()
    expect(state.enqueueNext).toHaveBeenCalledOnce()
    expect(state.enqueueNext).toHaveBeenCalledWith({
      after: { attempt: 1, itemId: "a", kind: "item" },
      createdVia: "api",
      delayMs: undefined,
      planId: "plan-1",
      waits: undefined,
      workspaceId: "ws-1",
    })
    expect(state.finishDrafting).not.toHaveBeenCalled()
  })

  test("writes the drafts with the origin the plan was started from", async () => {
    state.claimNextItem.mockResolvedValue(claim("a"))

    await runWritePlanDraftsStep(data, deps)

    expect(state.writeItemDraft.mock.calls[0][0].createdVia).toBe("api")
  })

  test("renews the plan's lease first and stops when it is no longer drafting", async () => {
    state.renewDraftingLease.mockResolvedValue(false)

    await runWritePlanDraftsStep(data, deps)

    expect(state.claimNextItem).not.toHaveBeenCalled()
    expect(state.enqueueNext).not.toHaveBeenCalled()
    expect(state.finishDrafting).not.toHaveBeenCalled()
  })

  test("with no line left it marks abandoned lines, ends the plan and queues nothing", async () => {
    state.claimNextItem.mockResolvedValue(null)

    await runWritePlanDraftsStep(data, deps)

    expect(state.failAbandonedItems).toHaveBeenCalledOnce()
    expect(state.finishDrafting).toHaveBeenCalledWith({
      planId: "plan-1",
      workspaceId: "ws-1",
    })
    expect(state.enqueueNext).not.toHaveBeenCalled()
  })

  test("a line the AI refuses is failed with its code and the next step still follows", async () => {
    state.claimNextItem.mockResolvedValue(claim("b"))
    state.writeItemDraft.mockRejectedValue(new PostAiProviderFailure("timeout"))

    await runWritePlanDraftsStep(data, deps)

    expect(state.failItem).toHaveBeenCalledWith({
      claim: claim("b"),
      errorCode: "timeout",
    })
    expect(state.enqueueNext).toHaveBeenCalledOnce()
  })

  test("an unexpected error marks the line failed with a general code, not the error's text", async () => {
    state.claimNextItem.mockResolvedValue(claim("a"))
    state.writeItemDraft.mockRejectedValue(new Error("secret internals"))

    await runWritePlanDraftsStep(data, deps)

    expect(state.failItem).toHaveBeenCalledWith({
      claim: claim("a"),
      errorCode: "draftFailed",
    })
  })

  test("the key of the paid call carries the idea, so a re-claim after a crash replays the paid answer", async () => {
    state.claimNextItem.mockResolvedValue(claim("a", 3))

    await runWritePlanDraftsStep(data, deps)

    expect(state.writeItemDraft.mock.calls[0][0].run.idempotencyKey).toBe(
      "plan:plan-1:a:idea-a",
    )
  })
})

describe("runWritePlanDraftsStep: the limits", () => {
  test.each([
    ["the per-minute limit", "aiRateLimited"],
    ["another call of the plan in flight", "aiRequestInProgress"],
  ])("%s: the claim is released and the next step waits, never failing the line", async (_label, code) => {
    state.claimNextItem.mockResolvedValue(claim("a"))
    state.writeItemDraft.mockRejectedValue(limited(code))

    await runWritePlanDraftsStep(data, deps)

    expect(state.releaseItem).toHaveBeenCalledWith({ claim: claim("a") })
    expect(state.failItem).not.toHaveBeenCalled()
    expect(state.enqueueNext).toHaveBeenCalledWith(
      expect.objectContaining({ delayMs: 15_000, waits: 1 }),
    )
  })

  test("the wait is counted, and after one full window the line fails (it is not dropped silently)", async () => {
    state.claimNextItem.mockResolvedValue(claim("a"))
    state.writeItemDraft.mockRejectedValue(limited("aiRateLimited"))

    await runWritePlanDraftsStep({ ...data, waits: 4 }, deps)

    expect(state.releaseItem).not.toHaveBeenCalled()
    expect(state.failItem).toHaveBeenCalledWith({
      claim: claim("a"),
      errorCode: "aiRateLimited",
    })
    expect(state.enqueueNext).toHaveBeenCalledWith(
      expect.objectContaining({ delayMs: undefined }),
    )
  })

  test("the day's limit stops the plan: the line says why, the plan goes back to ready, nothing is queued", async () => {
    state.claimNextItem.mockResolvedValue(claim("a"))
    state.writeItemDraft.mockRejectedValue(limited("aiDailyLimitReached"))

    await runWritePlanDraftsStep(data, deps)

    expect(state.failItem).toHaveBeenCalledWith({
      claim: claim("a"),
      errorCode: "aiDailyLimitReached",
    })
    expect(state.releaseDrafting).toHaveBeenCalledWith({
      planId: "plan-1",
      workspaceId: "ws-1",
    })
    expect(state.releaseItem).not.toHaveBeenCalled()
    expect(state.enqueueNext).not.toHaveBeenCalled()
  })
})

describe("the id of a step", () => {
  test("is unique per step, has no colon, and the same step is the same id", () => {
    const start = writePlanDraftsJobId("p1", { generation: 5, kind: "start" })
    const restart = writePlanDraftsJobId("p1", { generation: 6, kind: "start" })
    const afterA = writePlanDraftsJobId("p1", {
      attempt: 1,
      itemId: "a",
      kind: "item",
    })
    const afterAAgain = writePlanDraftsJobId("p1", {
      attempt: 2,
      itemId: "a",
      kind: "item",
    })

    expect(new Set([start, restart, afterA, afterAAgain]).size).toBe(4)
    for (const id of [start, restart, afterA, afterAAgain]) {
      expect(id).not.toContain(":")
    }
    expect(
      writePlanDraftsJobId("p1", { attempt: 1, itemId: "a", kind: "item" }),
    ).toBe(afterA)
  })
})
