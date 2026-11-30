import { UnrecoverableError } from "bullmq"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({ runChannelPostRefresh: vi.fn() }))

vi.mock("@chatbotx.io/channel-registry/channel-post-refresh", () => ({
  ChannelPostEnrichOutcome: {
    filled: "filled",
    permanent: "permanent",
    retry: "retry",
  },
  runChannelPostRefresh: mocks.runChannelPostRefresh,
}))

const { refreshChannelPost } = await import(
  "../src/channel-post-sync/refresh-channel-post"
)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.runChannelPostRefresh.mockResolvedValue("refreshed")
})

describe("refreshChannelPost (the low job)", () => {
  test("runs the one shared refresh with the job's data, publish target included", async () => {
    const data = {
      channelPostId: "9",
      publishedTarget: { socialPostId: "p-1", targetId: "t-1" },
      workspaceId: "ws-1",
    }

    await refreshChannelPost(data)

    expect(mocks.runChannelPostRefresh).toHaveBeenCalledExactlyOnceWith(data)
  })

  test("never throws, whatever the outcome", async () => {
    mocks.runChannelPostRefresh.mockResolvedValue("rateLimited")

    await expect(
      refreshChannelPost({ channelPostId: "9", workspaceId: "ws-1" }),
    ).resolves.toBeUndefined()
  })
})

describe("refreshChannelPost with purpose enrich", () => {
  const data = {
    channelPostId: "9",
    purpose: "enrich" as const,
    workspaceId: "ws-1",
  }

  test("passes the purpose through and resolves once the post is described", async () => {
    mocks.runChannelPostRefresh.mockResolvedValue("filled")

    await expect(refreshChannelPost(data)).resolves.toBeUndefined()

    expect(mocks.runChannelPostRefresh).toHaveBeenCalledExactlyOnceWith(data)
  })

  test("throws so BullMQ retries while the channel cannot describe the post yet", async () => {
    mocks.runChannelPostRefresh.mockResolvedValue("retry")

    await expect(refreshChannelPost(data)).rejects.toThrow()
  })

  test("a permanent channel error raises UnrecoverableError so the job fails (and keeps its id) instead of completing", async () => {
    mocks.runChannelPostRefresh.mockResolvedValue("permanent")

    await expect(refreshChannelPost(data)).rejects.toBeInstanceOf(
      UnrecoverableError,
    )
  })

  test("a job without a purpose never throws, whatever the outcome", async () => {
    mocks.runChannelPostRefresh.mockResolvedValue("channelUnavailable")

    await expect(
      refreshChannelPost({ channelPostId: "9", workspaceId: "ws-1" }),
    ).resolves.toBeUndefined()
  })
})
