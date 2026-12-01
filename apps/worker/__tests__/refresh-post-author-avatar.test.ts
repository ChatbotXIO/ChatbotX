import { describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  blocked: { value: false },
  refresh: vi.fn(async () => "stored"),
}))

vi.mock("@chatbotx.io/business", () => ({
  channelPostAuthorAvatarService: { refresh: mocks.refresh },
  withBlockedOwnerGuard: async (
    _workspaceId: string,
    run: () => Promise<void>,
  ) => {
    if (!mocks.blocked.value) {
      await run()
    }
  },
}))
vi.mock("@chatbotx.io/channel-registry/post-author-avatar-ops", () => ({
  createPostAuthorAvatarOps: () => ({ fetchPictureUrl: vi.fn() }),
}))
vi.mock("../src/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn() },
}))

import { refreshPostAuthorAvatar } from "../src/channel-post-sync/refresh-post-author-avatar"

describe("refreshPostAuthorAvatar", () => {
  test("hands the ids to the service with the channel ops", async () => {
    await refreshPostAuthorAvatar({
      channelPostAuthorId: "a1",
      workspaceId: "w1",
    })

    expect(mocks.refresh).toHaveBeenCalledWith(
      { channelPostAuthorId: "a1", workspaceId: "w1" },
      expect.objectContaining({ fetchPictureUrl: expect.any(Function) }),
    )
  })

  test("does nothing for a blocked workspace owner", async () => {
    mocks.refresh.mockClear()
    mocks.blocked.value = true

    await refreshPostAuthorAvatar({
      channelPostAuthorId: "a1",
      workspaceId: "w1",
    })
    mocks.blocked.value = false

    expect(mocks.refresh).not.toHaveBeenCalled()
  })
})
