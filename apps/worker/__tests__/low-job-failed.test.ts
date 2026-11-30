import { type Job, UnrecoverableError } from "bullmq"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }))

vi.mock("../src/lib/logger", () => ({
  logger: { error: mocks.error, warn: mocks.warn },
}))

const { handleLowJobFailed } = await import(
  "../src/channel-post-sync/low-job-failed"
)

const job = (data: unknown, attemptsMade: number, attempts?: number) =>
  ({
    data,
    id: "j1",
    opts: { attempts },
    attemptsMade,
  }) as never as Job

const enrich = {
  data: { channelPostId: "9", purpose: "enrich", workspaceId: "ws-1" },
  type: "refreshChannelPost",
}

beforeEach(() => vi.clearAllMocks())

describe("handleLowJobFailed", () => {
  test("a description fill with attempts left logs at warn only", () => {
    handleLowJobFailed(job(enrich, 1, 4) as never, new Error("later"))

    expect(mocks.warn).toHaveBeenCalledTimes(1)
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test("a permanent refusal of a description fill logs at warn, whatever the attempt", () => {
    handleLowJobFailed(
      job(enrich, 1, 4) as never,
      new UnrecoverableError("refused"),
    )
    handleLowJobFailed(
      job(enrich, 4, 4) as never,
      new UnrecoverableError("refused"),
    )

    expect(mocks.warn).toHaveBeenCalledTimes(2)
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test("the last attempt of a description fill logs at error", () => {
    handleLowJobFailed(job(enrich, 4, 4) as never, new Error("gone"))

    expect(mocks.error).toHaveBeenCalledTimes(1)
    expect(mocks.warn).not.toHaveBeenCalled()
  })

  test("every other low job keeps the default error log", () => {
    handleLowJobFailed(
      job(
        {
          data: { channelPostId: "9", workspaceId: "ws-1" },
          type: "refreshChannelPost",
        },
        1,
        4,
      ) as never,
      new Error("x"),
    )
    handleLowJobFailed(
      job({ data: {}, type: "syncChannelPosts" }, 1) as never,
      new Error("y"),
    )

    expect(mocks.error).toHaveBeenCalledTimes(2)
    expect(mocks.warn).not.toHaveBeenCalled()
  })
})
