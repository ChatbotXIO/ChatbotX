import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  findByExternalId: vi.fn(),
  getPublicFileUrl: vi.fn((path: string) => `https://files.example/${path}`),
  incrementCommentsCount: vi.fn(),
  insertBare: vi.fn(),
  markCommentCounted: vi.fn(),
  requestMetricsRefresh: vi.fn(),
  isDatabaseError: vi.fn(() => false),
  loggerInfo: vi.fn(),
  loggerWarn: vi.fn(),
  markMetadataAttempt: vi.fn(),
  listFilterOptions: vi.fn(),
  resolveTenantSettings: vi.fn(),
  saveMetadata: vi.fn(),
  savePartialMetadata: vi.fn(),
  queueAdd: vi.fn(),
  uploadFileFromUrl: vi.fn(),
  updateIntegrationIfChanged: vi.fn(),
  claimMetadataRetry: vi.fn(),
  incrementPhoneCommentsCount: vi.fn(),
  markPhoneCounted: vi.fn(),
  findListedPostsWithoutThumbnail: vi.fn(),
  saveListedPostThumbnail: vi.fn(),
}))

vi.mock("@chatbotx.io/database/client", () => ({
  isDatabaseError: mocks.isDatabaseError,
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  channelPostRepository: {
    claimMetadataRetry: mocks.claimMetadataRetry,
    findByExternalId: mocks.findByExternalId,
    incrementCommentsCount: mocks.incrementCommentsCount,
    incrementPhoneCommentsCount: mocks.incrementPhoneCommentsCount,
    insertBare: mocks.insertBare,
    listFilterOptions: mocks.listFilterOptions,
    markMetadataAttempt: mocks.markMetadataAttempt,
    saveMetadata: mocks.saveMetadata,
    savePartialMetadata: mocks.savePartialMetadata,
    updateIntegrationIfChanged: mocks.updateIntegrationIfChanged,
  },
  findListedPostsWithoutThumbnail: mocks.findListedPostsWithoutThumbnail,
  saveListedPostThumbnail: mocks.saveListedPostThumbnail,
}))

vi.mock("@chatbotx.io/filesystem", () => ({
  uploadFileFromUrl: mocks.uploadFileFromUrl,
}))

vi.mock("@chatbotx.io/worker-config", () => ({
  LowJobAction: { refreshChannelPost: "refreshChannelPost" },
  lowQueue: { add: mocks.queueAdd },
}))

vi.mock("@chatbotx.io/redis", () => ({
  invalidateCacheByTags: vi.fn(),
}))

vi.mock("../src/logger", () => ({
  logger: { info: mocks.loggerInfo, warn: mocks.loggerWarn },
}))
vi.mock("../src/message/service", () => ({
  messageService: {
    markCommentCounted: mocks.markCommentCounted,
    markPhoneCounted: mocks.markPhoneCounted,
  },
}))

vi.mock("../src/channel-post/metrics-refresh.service", () => ({
  channelPostMetricsRefreshService: {
    requestMetricsRefresh: mocks.requestMetricsRefresh,
  },
}))

vi.mock("../src/platform/settings", () => ({
  resolveTenantSettings: mocks.resolveTenantSettings,
}))

vi.mock("../src/utils", () => ({
  getPublicFileUrl: mocks.getPublicFileUrl,
}))

const { channelPostService } = await import("../src/channel-post/service")

const input = {
  externalPostId: "1780",
  fetchDetails: vi.fn(),
  inboxId: "inbox-1",
  integrationId: "integration-1",
  channel: "instagram",
  sourceAccountId: "account-1",
  workspaceId: "workspace-1",
}

describe("channelPostService.resolveForComment", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findByExternalId.mockResolvedValue(null)
    mocks.insertBare.mockResolvedValue("post-1")
    mocks.updateIntegrationIfChanged.mockResolvedValue(false)
    mocks.claimMetadataRetry.mockResolvedValue(false)
    mocks.markMetadataAttempt.mockResolvedValue(undefined)
    mocks.listFilterOptions.mockResolvedValue([])
    mocks.saveMetadata.mockResolvedValue(undefined)
    mocks.uploadFileFromUrl.mockResolvedValue({ originPath: "thumbnail.png" })
    mocks.requestMetricsRefresh.mockResolvedValue({
      fresh: 0,
      queued: 1,
      skipped: 0,
    })
  })

  test("a post the comment just created gets one refresh of its counts", async () => {
    input.fetchDetails.mockResolvedValueOnce({ caption: "A post" })
    await channelPostService.resolveForComment(input)

    expect(mocks.requestMetricsRefresh).toHaveBeenCalledExactlyOnceWith({
      channelPostIds: ["post-1"],
      workspaceId: "workspace-1",
    })
  })

  test("a failing refresh request never fails the comment", async () => {
    input.fetchDetails.mockResolvedValueOnce({ caption: "A post" })
    mocks.requestMetricsRefresh.mockRejectedValueOnce(new Error("redis down"))

    await expect(channelPostService.resolveForComment(input)).resolves.toBe(
      "post-1",
    )

    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ channelPostId: "post-1" }),
      "channel-post: requesting the counts of a new post failed",
    )
  })

  test("a post that already exists is not refreshed again by a comment", async () => {
    mocks.findByExternalId.mockResolvedValue({
      id: "post-9",
      integrationId: "integration-1",
      metadataFetchedAt: new Date(),
    })

    await channelPostService.resolveForComment(input)

    expect(mocks.requestMetricsRefresh).not.toHaveBeenCalled()
  })

  test("records the bare post even when metadata hydration fails", async () => {
    input.fetchDetails.mockRejectedValueOnce(new Error("Graph unavailable"))

    await expect(channelPostService.resolveForComment(input)).resolves.toBe(
      "post-1",
    )

    expect(mocks.insertBare).toHaveBeenCalledWith(input)
    expect(mocks.markMetadataAttempt).toHaveBeenCalledWith({
      id: "post-1",
      workspaceId: "workspace-1",
    })
    expect(mocks.loggerWarn).toHaveBeenCalledOnce()
  })

  test("keeps text metadata when the thumbnail re-host fails", async () => {
    input.fetchDetails.mockResolvedValue({
      caption: "A post",
      mediaType: "IMAGE",
      permalink: "https://instagram.com/p/1",
      publishedAt: new Date("2026-09-30T00:00:00.000Z"),
      thumbnailUrl: "https://cdn.example/photo.jpg",
    })
    mocks.uploadFileFromUrl.mockRejectedValueOnce(new Error("too large"))

    await expect(channelPostService.resolveForComment(input)).resolves.toBe(
      "post-1",
    )

    // A failed/oversized thumbnail must not discard the text metadata, and the
    // post must not be marked for retry (metadataFetchedAt gets set on save).
    expect(mocks.saveMetadata).toHaveBeenCalledWith({
      id: "post-1",
      metadata: {
        caption: "A post",
        mediaType: "IMAGE",
        permalink: "https://instagram.com/p/1",
        publishedAt: new Date("2026-09-30T00:00:00.000Z"),
        thumbnail: null,
      },
      workspaceId: "workspace-1",
    })
    expect(mocks.markMetadataAttempt).not.toHaveBeenCalled()
  })

  test("does not record a post after its workspace FK was removed", async () => {
    const foreignKeyError = { cause: { code: "23503" } }
    mocks.insertBare.mockRejectedValueOnce(foreignKeyError)
    mocks.isDatabaseError.mockImplementation(
      (error) => error === foreignKeyError,
    )

    await expect(
      channelPostService.resolveForComment(input),
    ).resolves.toBeNull()

    expect(mocks.loggerInfo).toHaveBeenCalledOnce()
  })

  test("namespaces post lookups and inserts by channel", async () => {
    await channelPostService.resolveForComment({
      ...input,
      channel: "messenger",
    })

    // The same bare id on another channel must resolve to its own row.
    expect(mocks.findByExternalId).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "messenger", externalPostId: "1780" }),
    )
    expect(mocks.insertBare).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "messenger", externalPostId: "1780" }),
    )
  })

  test("uses the conflict winner without fetching metadata a second time", async () => {
    mocks.insertBare.mockResolvedValue(null)
    mocks.findByExternalId.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: "post-1",
      integrationId: "integration-1",
      metadataFetchedAt: new Date("2026-09-30T00:00:00.000Z"),
    })

    await expect(channelPostService.resolveForComment(input)).resolves.toBe(
      "post-1",
    )

    expect(mocks.insertBare).toHaveBeenCalledOnce()
    expect(mocks.claimMetadataRetry).not.toHaveBeenCalled()
    expect(input.fetchDetails).not.toHaveBeenCalled()
  })

  test("keeps a hydrated same-integration post on the read-only fast path", async () => {
    mocks.findByExternalId.mockResolvedValue({
      id: "post-1",
      integrationId: "integration-1",
      metadataFetchedAt: new Date("2026-09-30T00:00:00.000Z"),
    })

    await expect(channelPostService.resolveForComment(input)).resolves.toBe(
      "post-1",
    )

    expect(mocks.updateIntegrationIfChanged).not.toHaveBeenCalled()
    expect(mocks.claimMetadataRetry).not.toHaveBeenCalled()
    expect(input.fetchDetails).not.toHaveBeenCalled()
  })

  test("claims a missing-metadata post after reconnecting its integration", async () => {
    mocks.findByExternalId.mockResolvedValue({
      id: "post-1",
      integrationId: "old-integration",
      metadataFetchedAt: null,
    })
    mocks.claimMetadataRetry.mockResolvedValue(true)
    input.fetchDetails.mockResolvedValueOnce({
      caption: "A post",
      publishedAt: null,
      thumbnailUrl: null,
    })

    await expect(channelPostService.resolveForComment(input)).resolves.toBe(
      "post-1",
    )

    expect(mocks.updateIntegrationIfChanged).toHaveBeenCalledWith(input)
    expect(mocks.claimMetadataRetry).toHaveBeenCalledWith({
      id: "post-1",
      maxRetryAgeMs: 24 * 60 * 60 * 1000,
      retryIntervalMs: 10 * 60 * 1000,
      workspaceId: "workspace-1",
    })
    expect(mocks.saveMetadata).toHaveBeenCalledWith({
      id: "post-1",
      metadata: {
        caption: "A post",
        mediaType: null,
        permalink: null,
        publishedAt: null,
        thumbnail: null,
      },
      workspaceId: "workspace-1",
    })
  })

  test("keeps PostgreSQL's timestamp cursor value unchanged", async () => {
    mocks.listFilterOptions.mockResolvedValue([
      {
        caption: "A post",
        externalPostId: "1780",
        id: "post-1",
        inboxId: "inbox-1",
        inboxName: "Instagram",
        channel: "instagram",
        permalink: "https://instagram.com/p/post-1",
        publishedAt: new Date("2026-09-30T00:00:00.000Z"),
        sortAt: "2026-09-30 00:00:00.123456+00",
        thumbnail: null,
      },
      {
        caption: "Another post",
        externalPostId: "1781",
        id: "post-2",
        inboxId: "inbox-1",
        inboxName: "Instagram",
        channel: "instagram",
        permalink: null,
        publishedAt: null,
        sortAt: "2026-09-30 00:00:00.123455+00",
        thumbnail: null,
      },
    ])
    mocks.resolveTenantSettings.mockResolvedValue({
      storageUrl: "https://files.example/",
    })

    await expect(
      channelPostService.listFilterOptions({
        limit: 1,
        workspaceId: "workspace-1",
      }),
    ).resolves.toEqual({
      items: [
        {
          caption: "A post",
          externalPostId: "1780",
          id: "post-1",
          inboxId: "inbox-1",
          inboxName: "Instagram",
          channel: "instagram",
          permalink: "https://instagram.com/p/post-1",
          publishedAt: new Date("2026-09-30T00:00:00.000Z"),
          thumbnailUrl: null,
        },
      ],
      nextCursor: {
        id: "post-1",
        sortAt: "2026-09-30 00:00:00.123456+00",
      },
    })
  })

  test("skips and logs a post whose stored channel is not a known channel", async () => {
    const row = {
      caption: "A post",
      externalPostId: "1780",
      id: "post-1",
      inboxId: "inbox-1",
      inboxName: "Inbox",
      permalink: null,
      publishedAt: null,
      thumbnail: null,
    }
    mocks.listFilterOptions.mockResolvedValue([
      { ...row, channel: "retired-channel", sortAt: "2026-09-30 00:00:00+00" },
      {
        ...row,
        channel: "messenger",
        externalPostId: "1781",
        id: "post-2",
        sortAt: "2026-09-29 00:00:00+00",
      },
    ])
    mocks.resolveTenantSettings.mockResolvedValue({
      storageUrl: "https://files.example/",
    })

    const result = await channelPostService.listFilterOptions({
      limit: 5,
      workspaceId: "workspace-1",
    })

    // One bad row never fails the picker; the valid post is still returned.
    expect(result.items.map((item) => item.id)).toEqual(["post-2"])
    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ channelPostId: "post-1" }),
      expect.stringContaining("unknown channel"),
    )
  })

  test("bounds a hanging metadata fetch and retains the bare post", async () => {
    vi.useFakeTimers()
    input.fetchDetails.mockImplementation(
      () => new Promise<never>(() => undefined),
    )

    const resolving = channelPostService.resolveForComment(input)
    await vi.advanceTimersByTimeAsync(15_000)

    await expect(resolving).resolves.toBe("post-1")
    expect(mocks.markMetadataAttempt).toHaveBeenCalledWith({
      id: "post-1",
      workspaceId: "workspace-1",
    })

    vi.useRealTimers()
  })
})

describe("channelPostService.resolveForCommentWithSettings", () => {
  const storedPost = {
    hideComments: true,
    hidePhoneComments: false,
    id: "post-9",
    integrationId: "integration-1",
    liveStatus: null,
    metadataFetchedAt: new Date("2026-11-01T00:00:00.000Z"),
    skipComments: true,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findByExternalId.mockResolvedValue(null)
    mocks.insertBare.mockResolvedValue("post-1")
    mocks.updateIntegrationIfChanged.mockResolvedValue(false)
    mocks.claimMetadataRetry.mockResolvedValue(false)
    mocks.saveMetadata.mockResolvedValue(undefined)
  })

  test("returns the stored switches of an existing post from the same read", async () => {
    mocks.findByExternalId.mockResolvedValue(storedPost)

    await expect(
      channelPostService.resolveForCommentWithSettings(input),
    ).resolves.toEqual({
      id: "post-9",
      liveStatus: null,
      settings: {
        hideComments: true,
        hidePhoneComments: false,
        skipComments: true,
      },
    })
    expect(mocks.findByExternalId).toHaveBeenCalledTimes(1)
  })

  test("a post just recorded from its first comment has every switch off", async () => {
    input.fetchDetails.mockResolvedValue({})

    await expect(
      channelPostService.resolveForCommentWithSettings(input),
    ).resolves.toEqual({
      id: "post-1",
      liveStatus: null,
      settings: {
        hideComments: false,
        hidePhoneComments: false,
        skipComments: false,
      },
    })
  })

  test("a post a concurrent comment recorded first returns that row's switches", async () => {
    mocks.insertBare.mockResolvedValueOnce(null)
    mocks.findByExternalId
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(storedPost)

    const resolved =
      await channelPostService.resolveForCommentWithSettings(input)

    expect(resolved?.id).toBe("post-9")
    expect(resolved?.settings.hideComments).toBe(true)
  })

  test("returns the stored live status so a live comment can skip a no-op write", async () => {
    mocks.findByExternalId.mockResolvedValue({
      ...storedPost,
      liveStatus: "live",
    })

    const resolved =
      await channelPostService.resolveForCommentWithSettings(input)

    expect(resolved?.liveStatus).toBe("live")
  })

  test("resolveForComment still answers just the id", async () => {
    mocks.findByExternalId.mockResolvedValue(storedPost)

    await expect(channelPostService.resolveForComment(input)).resolves.toBe(
      "post-9",
    )
  })

  describe("recordPhoneComment", () => {
    const comment = {
      createdAt: new Date("2026-11-22T10:00:00.123Z"),
      id: "m1",
    }
    const record = () =>
      channelPostService.recordPhoneComment({
        comment,
        id: "post-9",
        workspaceId: "workspace-1",
      })
    const mark = {
      createdAt: comment.createdAt,
      id: "m1",
      workspaceId: "workspace-1",
    }

    beforeEach(() => {
      mocks.markPhoneCounted.mockResolvedValue(true)
      mocks.incrementPhoneCommentsCount.mockResolvedValue(undefined)
    })

    test("marks the comment and then counts it on the post", async () => {
      await record()

      expect(mocks.markPhoneCounted).toHaveBeenCalledWith(mark)
      expect(mocks.incrementPhoneCommentsCount).toHaveBeenCalledWith({
        id: "post-9",
        workspaceId: "workspace-1",
      })
    })

    test("a comment that is already marked counts nothing", async () => {
      mocks.markPhoneCounted.mockResolvedValue(false)

      await record()

      expect(mocks.incrementPhoneCommentsCount).not.toHaveBeenCalled()
    })

    test("a failed count fails the call but never takes the mark back", async () => {
      mocks.incrementPhoneCommentsCount.mockRejectedValueOnce(
        new Error("db down"),
      )

      await expect(record()).rejects.toThrow("db down")

      // The outcome of the failed write is unknown, so the mark stays: undoing
      // it could count the comment twice. The count may fall short (and is
      // repaired from the comments on a refresh), never run over.
      expect(
        (mocks as Record<string, unknown>).unmarkPhoneCounted,
      ).toBeUndefined()
    })

    test("the retry of a failed count finds the mark and adds nothing, so the count never runs over", async () => {
      mocks.incrementPhoneCommentsCount.mockRejectedValueOnce(
        new Error("db down"),
      )
      await expect(record()).rejects.toThrow("db down")

      mocks.markPhoneCounted.mockResolvedValue(false)
      await record()

      expect(mocks.incrementPhoneCommentsCount).toHaveBeenCalledTimes(1)
    })

    test("a storage failure on the mark propagates and counts nothing", async () => {
      mocks.markPhoneCounted.mockRejectedValueOnce(new Error("shard down"))

      await expect(record()).rejects.toThrow("shard down")
      expect(mocks.incrementPhoneCommentsCount).not.toHaveBeenCalled()
    })
  })
})

describe("channelPostService.rehostListedThumbnails", () => {
  const posts = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      externalPostId: `ext-${index}`,
      thumbnailUrl: `https://cdn.example/${index}.jpg`,
    }))
  const missing = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      externalPostId: `ext-${index}`,
      id: `post-${index}`,
    }))

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.saveListedPostThumbnail.mockResolvedValue(undefined)
    mocks.uploadFileFromUrl.mockResolvedValue({ originPath: "thumbnail.png" })
  })

  test("downloads and stores a thumbnail only for the listed posts that have none", async () => {
    mocks.findListedPostsWithoutThumbnail.mockResolvedValue(missing(2))

    await channelPostService.rehostListedThumbnails({
      channel: "messenger",
      deadline: Date.now() + 60_000,
      posts: posts(5),
      workspaceId: "workspace-1",
    })

    expect(mocks.findListedPostsWithoutThumbnail).toHaveBeenCalledWith({
      channel: "messenger",
      externalPostIds: ["ext-0", "ext-1", "ext-2", "ext-3", "ext-4"],
      workspaceId: "workspace-1",
    })
    expect(mocks.uploadFileFromUrl).toHaveBeenCalledTimes(2)
    expect(mocks.saveListedPostThumbnail).toHaveBeenCalledWith({
      id: "post-0",
      thumbnail: "thumbnail.png",
      workspaceId: "workspace-1",
    })
  })

  test("never looks up a post whose listing carried no thumbnail url", async () => {
    mocks.findListedPostsWithoutThumbnail.mockResolvedValue([])

    await channelPostService.rehostListedThumbnails({
      channel: "messenger",
      deadline: Date.now() + 60_000,
      posts: [
        { externalPostId: "a", thumbnailUrl: null },
        { externalPostId: "b", thumbnailUrl: "https://cdn.example/b.jpg" },
      ],
      workspaceId: "workspace-1",
    })

    expect(mocks.findListedPostsWithoutThumbnail).toHaveBeenCalledWith(
      expect.objectContaining({ externalPostIds: ["b"] }),
    )
  })

  test("downloads at most five at a time", async () => {
    mocks.findListedPostsWithoutThumbnail.mockResolvedValue(missing(12))
    let running = 0
    let peak = 0
    mocks.uploadFileFromUrl.mockImplementation(async () => {
      running += 1
      peak = Math.max(peak, running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running -= 1
      return { originPath: "thumbnail.png" }
    })

    await channelPostService.rehostListedThumbnails({
      channel: "messenger",
      deadline: Date.now() + 60_000,
      posts: posts(12),
      workspaceId: "workspace-1",
    })

    expect(mocks.uploadFileFromUrl).toHaveBeenCalledTimes(12)
    expect(peak).toBe(5)
  })

  test("stops starting downloads once the deadline has passed", async () => {
    mocks.findListedPostsWithoutThumbnail.mockResolvedValue(missing(10))

    await channelPostService.rehostListedThumbnails({
      channel: "messenger",
      deadline: Date.now() - 1,
      posts: posts(10),
      workspaceId: "workspace-1",
    })

    expect(mocks.uploadFileFromUrl).not.toHaveBeenCalled()
  })

  test("a failed download is logged and leaves the post without a thumbnail, never throws", async () => {
    mocks.findListedPostsWithoutThumbnail.mockResolvedValue(missing(2))
    mocks.uploadFileFromUrl
      .mockRejectedValueOnce(new Error("too large"))
      .mockResolvedValueOnce({ originPath: "ok.png" })

    await expect(
      channelPostService.rehostListedThumbnails({
        channel: "messenger",
        deadline: Date.now() + 60_000,
        posts: posts(2),
        workspaceId: "workspace-1",
      }),
    ).resolves.toBeUndefined()

    expect(mocks.saveListedPostThumbnail).toHaveBeenCalledTimes(1)
    expect(mocks.saveListedPostThumbnail).toHaveBeenCalledWith(
      expect.objectContaining({ id: "post-1", thumbnail: "ok.png" }),
    )
  })

  test("a failed lookup or a failed save is swallowed, never throws", async () => {
    mocks.findListedPostsWithoutThumbnail.mockRejectedValueOnce(
      new Error("db down"),
    )
    await expect(
      channelPostService.rehostListedThumbnails({
        channel: "messenger",
        deadline: Date.now() + 60_000,
        posts: posts(1),
        workspaceId: "workspace-1",
      }),
    ).resolves.toBeUndefined()
    expect(mocks.uploadFileFromUrl).not.toHaveBeenCalled()

    mocks.findListedPostsWithoutThumbnail.mockResolvedValue(missing(2))
    mocks.saveListedPostThumbnail
      .mockRejectedValueOnce(new Error("write failed"))
      .mockResolvedValueOnce(undefined)
    await expect(
      channelPostService.rehostListedThumbnails({
        channel: "messenger",
        deadline: Date.now() + 60_000,
        posts: posts(2),
        workspaceId: "workspace-1",
      }),
    ).resolves.toBeUndefined()
    expect(mocks.saveListedPostThumbnail).toHaveBeenCalledTimes(2)
  })
})

describe("channelPostService.recordWebhookComment", () => {
  const webhookInput = {
    channel: "threads",
    comment: { createdAt: new Date("2026-11-25T10:00:00.000Z"), id: "m1" },
    externalPostId: "root-1",
    inboxId: "inbox-1",
    integrationId: "integration-1",
    sourceAccountId: "account-1",
    workspaceId: "workspace-1",
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findByExternalId.mockResolvedValue({ id: "post-7" })
    mocks.markCommentCounted.mockResolvedValue(true)
    mocks.incrementCommentsCount.mockResolvedValue(undefined)
  })

  test("a new comment on a known post counts once, workspace-scoped", async () => {
    await channelPostService.recordWebhookComment(webhookInput)

    expect(mocks.markCommentCounted).toHaveBeenCalledWith({
      createdAt: webhookInput.comment.createdAt,
      id: "m1",
      workspaceId: "workspace-1",
    })
    expect(mocks.incrementCommentsCount).toHaveBeenCalledExactlyOnceWith({
      id: "post-7",
      workspaceId: "workspace-1",
    })
    expect(mocks.insertBare).not.toHaveBeenCalled()
  })

  test("a redelivered comment (mark already set) counts nothing", async () => {
    mocks.markCommentCounted.mockResolvedValue(false)

    await channelPostService.recordWebhookComment(webhookInput)

    expect(mocks.incrementCommentsCount).not.toHaveBeenCalled()
  })

  test("the first comment on an unknown post creates it bare from the root post id, then counts", async () => {
    mocks.findByExternalId.mockResolvedValue(null)
    mocks.insertBare.mockResolvedValue("post-new")

    await channelPostService.recordWebhookComment(webhookInput)

    expect(mocks.insertBare).toHaveBeenCalledWith({
      channel: "threads",
      externalPostId: "root-1",
      inboxId: "inbox-1",
      integrationId: "integration-1",
      sourceAccountId: "account-1",
      workspaceId: "workspace-1",
    })
    expect(mocks.incrementCommentsCount).toHaveBeenCalledWith({
      id: "post-new",
      workspaceId: "workspace-1",
    })
    // No metadata fetch, no refresh request: the platform has nothing to add.
    expect(mocks.requestMetricsRefresh).not.toHaveBeenCalled()
  })

  test("losing the insert race counts on the winner's row", async () => {
    mocks.findByExternalId
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "post-winner" })
    mocks.insertBare.mockResolvedValue(null)

    await channelPostService.recordWebhookComment(webhookInput)

    expect(mocks.incrementCommentsCount).toHaveBeenCalledWith({
      id: "post-winner",
      workspaceId: "workspace-1",
    })
  })

  test("a post the comment path already resolved is not looked up again", async () => {
    await channelPostService.recordWebhookComment({
      ...webhookInput,
      channelPostId: "post-9",
    })

    expect(mocks.findByExternalId).not.toHaveBeenCalled()
    expect(mocks.incrementCommentsCount).toHaveBeenCalledWith({
      id: "post-9",
      workspaceId: "workspace-1",
    })
  })

  test.each([
    "messenger",
    "instagram",
    "tiktok",
    "whatsapp",
  ])("%s reports its own comment count, so nothing is counted here", async (channel) => {
    await channelPostService.recordWebhookComment({
      ...webhookInput,
      channel,
    })

    expect(mocks.markCommentCounted).not.toHaveBeenCalled()
    expect(mocks.incrementCommentsCount).not.toHaveBeenCalled()
    expect(mocks.findByExternalId).not.toHaveBeenCalled()
  })

  test("a failure before the mark leaves the comment uncounted so a retry counts it", async () => {
    mocks.findByExternalId.mockRejectedValue(new Error("db down"))

    await expect(
      channelPostService.recordWebhookComment(webhookInput),
    ).rejects.toThrow("db down")
    expect(mocks.markCommentCounted).not.toHaveBeenCalled()
  })
})

describe.each([
  "threads",
  "tiktok",
])("channelPostService.resolveForComment on %s", (channel) => {
  const channelInput = {
    ...input,
    channel,
    fetchDetails: vi.fn(),
    sourceAccountId: "account-1",
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findByExternalId.mockResolvedValue(null)
    mocks.insertBare.mockResolvedValue("post-1")
    mocks.updateIntegrationIfChanged.mockResolvedValue(false)
    mocks.claimMetadataRetry.mockResolvedValue(false)
    mocks.markMetadataAttempt.mockResolvedValue(undefined)
    mocks.listFilterOptions.mockResolvedValue([])
    mocks.saveMetadata.mockResolvedValue(undefined)
    mocks.uploadFileFromUrl.mockResolvedValue({ originPath: "thumbnail.png" })
    mocks.requestMetricsRefresh.mockResolvedValue({
      fresh: 0,
      queued: 1,
      skipped: 0,
    })
  })

  test("a new post is inserted for the channel and its details are fetched exactly once", async () => {
    channelInput.fetchDetails.mockResolvedValueOnce({
      caption: "A post",
      publishedAt: null,
      thumbnailUrl: null,
    })

    await expect(
      channelPostService.resolveForComment(channelInput),
    ).resolves.toBe("post-1")

    expect(mocks.insertBare).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ channel, workspaceId: "workspace-1" }),
    )
    expect(channelInput.fetchDetails).toHaveBeenCalledTimes(1)
    expect(mocks.saveMetadata).toHaveBeenCalledTimes(1)
  })

  test("the insert race loser fetches nothing", async () => {
    mocks.insertBare.mockResolvedValue(null)
    mocks.findByExternalId.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: "post-1",
      integrationId: "integration-1",
      metadataFetchedAt: new Date("2026-09-30T00:00:00.000Z"),
    })

    await channelPostService.resolveForComment(channelInput)

    expect(channelInput.fetchDetails).not.toHaveBeenCalled()
  })

  test("a redelivered comment on a hydrated post fetches nothing", async () => {
    mocks.findByExternalId.mockResolvedValue({
      id: "post-1",
      integrationId: "integration-1",
      metadataFetchedAt: new Date("2026-09-30T00:00:00.000Z"),
    })

    await channelPostService.resolveForComment(channelInput)

    expect(mocks.insertBare).not.toHaveBeenCalled()
    expect(channelInput.fetchDetails).not.toHaveBeenCalled()
  })

  test("missing metadata is retried only when the retry interval claim succeeds", async () => {
    mocks.findByExternalId.mockResolvedValue({
      id: "post-1",
      integrationId: "integration-1",
      metadataFetchedAt: null,
    })

    await channelPostService.resolveForComment(channelInput)
    expect(channelInput.fetchDetails).not.toHaveBeenCalled()

    mocks.claimMetadataRetry.mockResolvedValue(true)
    channelInput.fetchDetails.mockResolvedValueOnce({
      caption: "A post",
      publishedAt: null,
      thumbnailUrl: null,
    })
    await channelPostService.resolveForComment(channelInput)

    expect(mocks.claimMetadataRetry).toHaveBeenCalledTimes(2)
    expect(channelInput.fetchDetails).toHaveBeenCalledTimes(1)
  })

  test("a failed fetch keeps the bare post and marks the attempt", async () => {
    channelInput.fetchDetails.mockRejectedValueOnce(new Error("AUTH_FAILED"))

    await expect(
      channelPostService.resolveForComment(channelInput),
    ).resolves.toBe("post-1")

    expect(mocks.markMetadataAttempt).toHaveBeenCalledTimes(1)
    expect(mocks.saveMetadata).not.toHaveBeenCalled()
  })
})

describe("channelPostService background description fill", () => {
  const tiktokInput = {
    ...input,
    channel: "tiktok",
    fetchDetails: vi.fn(),
  }
  const partial = {
    partial: true,
    permalink: "https://www.tiktok.com/@a/video/1780",
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findByExternalId.mockResolvedValue(null)
    mocks.insertBare.mockResolvedValue("post-1")
    mocks.updateIntegrationIfChanged.mockResolvedValue(false)
    mocks.claimMetadataRetry.mockResolvedValue(false)
    mocks.markMetadataAttempt.mockResolvedValue(undefined)
    mocks.saveMetadata.mockResolvedValue(true)
    mocks.savePartialMetadata.mockResolvedValue(true)
    mocks.queueAdd.mockResolvedValue(undefined)
    mocks.requestMetricsRefresh.mockResolvedValue({
      fresh: 0,
      queued: 1,
      skipped: 0,
    })
  })

  test("a partial result saves only what is derivable and never marks the post described", async () => {
    tiktokInput.fetchDetails.mockResolvedValueOnce(partial)

    await channelPostService.resolveForComment(tiktokInput)

    expect(mocks.savePartialMetadata).toHaveBeenCalledExactlyOnceWith({
      id: "post-1",
      permalink: partial.permalink,
      workspaceId: "workspace-1",
    })
    // saveMetadata is what stamps metadataFetchedAt: it must not run.
    expect(mocks.saveMetadata).not.toHaveBeenCalled()
    expect(mocks.markMetadataAttempt).not.toHaveBeenCalled()
  })

  test("a partial result from the insert winner queues one deduped description fill and skips the counts request", async () => {
    tiktokInput.fetchDetails.mockResolvedValueOnce(partial)

    await channelPostService.resolveForComment(tiktokInput)

    expect(mocks.queueAdd).toHaveBeenCalledExactlyOnceWith(
      "refreshChannelPost",
      {
        data: {
          channelPostId: "post-1",
          purpose: "enrich",
          workspaceId: "workspace-1",
        },
        type: "refreshChannelPost",
      },
      expect.objectContaining({
        attempts: 4,
        backoff: { delay: 60_000, type: "exponential" },
        delay: 120_000,
        jobId: "enrich-channel-post-post-1",
        removeOnComplete: true,
        removeOnFail: { age: 24 * 60 * 60 },
      }),
    )
    expect(mocks.requestMetricsRefresh).not.toHaveBeenCalled()
  })

  test("the job id has no colon (BullMQ rejects it)", async () => {
    tiktokInput.fetchDetails.mockResolvedValueOnce(partial)

    await channelPostService.resolveForComment(tiktokInput)

    const options = mocks.queueAdd.mock.calls[0]?.[2] as { jobId: string }
    expect(options.jobId).not.toContain(":")
  })

  test("a failed fetch from the insert winner queues the description fill too", async () => {
    tiktokInput.fetchDetails.mockRejectedValueOnce(new Error("boom"))

    await channelPostService.resolveForComment(tiktokInput)

    expect(mocks.markMetadataAttempt).toHaveBeenCalledTimes(1)
    expect(mocks.queueAdd).toHaveBeenCalledTimes(1)
    expect(mocks.requestMetricsRefresh).not.toHaveBeenCalled()
  })

  test("a saved fetch queues nothing and asks for the counts", async () => {
    tiktokInput.fetchDetails.mockResolvedValueOnce({
      caption: "A post",
      thumbnailUrl: null,
    })

    await channelPostService.resolveForComment(tiktokInput)

    expect(mocks.queueAdd).not.toHaveBeenCalled()
    expect(mocks.requestMetricsRefresh).toHaveBeenCalledTimes(1)
  })

  test("the insert race loser queues nothing", async () => {
    mocks.insertBare.mockResolvedValue(null)
    mocks.findByExternalId.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: "post-1",
      integrationId: "integration-1",
      metadataFetchedAt: null,
    })

    await channelPostService.resolveForComment(tiktokInput)

    expect(tiktokInput.fetchDetails).not.toHaveBeenCalled()
    expect(mocks.queueAdd).not.toHaveBeenCalled()
  })

  test("a retry-claim winner whose fetch is still partial queues the fill; a claim loser does not", async () => {
    mocks.findByExternalId.mockResolvedValue({
      id: "post-1",
      integrationId: "integration-1",
      metadataFetchedAt: null,
    })
    mocks.claimMetadataRetry.mockResolvedValueOnce(false)
    await channelPostService.resolveForComment(tiktokInput)
    expect(mocks.queueAdd).not.toHaveBeenCalled()

    mocks.claimMetadataRetry.mockResolvedValueOnce(true)
    tiktokInput.fetchDetails.mockResolvedValueOnce(partial)
    await channelPostService.resolveForComment(tiktokInput)

    expect(mocks.queueAdd).toHaveBeenCalledTimes(1)
    expect(mocks.requestMetricsRefresh).not.toHaveBeenCalled()
  })

  test("a retry-claim winner whose fetch is saved asks for the counts and queues nothing", async () => {
    mocks.findByExternalId.mockResolvedValue({
      id: "post-1",
      integrationId: "integration-1",
      metadataFetchedAt: null,
    })
    mocks.claimMetadataRetry.mockResolvedValueOnce(true)
    tiktokInput.fetchDetails.mockResolvedValueOnce({ caption: "A post" })

    await channelPostService.resolveForComment(tiktokInput)

    expect(mocks.requestMetricsRefresh).toHaveBeenCalledExactlyOnceWith({
      channelPostIds: ["post-1"],
      workspaceId: "workspace-1",
    })
    expect(mocks.queueAdd).not.toHaveBeenCalled()
  })

  test("every schedule of one post uses the same job id and keeps a failed id for the retry window", async () => {
    mocks.findByExternalId.mockResolvedValue({
      id: "post-1",
      integrationId: "integration-1",
      metadataFetchedAt: null,
    })
    mocks.claimMetadataRetry.mockResolvedValue(true)
    tiktokInput.fetchDetails.mockResolvedValue(partial)

    await channelPostService.resolveForComment(tiktokInput)
    await channelPostService.resolveForComment(tiktokInput)

    const [first, second] = mocks.queueAdd.mock.calls.map(
      (call) => call[2] as { jobId: string; removeOnFail: { age: number } },
    )
    expect(first?.jobId).toBe("enrich-channel-post-post-1")
    expect(second?.jobId).toBe(first?.jobId)
    expect(first?.removeOnFail).toEqual({ age: 24 * 60 * 60 })
  })

  test("a failing enqueue is logged and never fails the comment", async () => {
    tiktokInput.fetchDetails.mockResolvedValueOnce(partial)
    mocks.queueAdd.mockRejectedValueOnce(new Error("redis down"))

    await expect(
      channelPostService.resolveForComment(tiktokInput),
    ).resolves.toBe("post-1")

    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({ channelPostId: "post-1" }),
      "channel-post: scheduling the description fill failed",
    )
  })

  test("the fetch failure log names the channel, the external post id and the error category", async () => {
    const { ChannelError, ChannelErrorCategory } = await import(
      "@chatbotx.io/sdk"
    )
    tiktokInput.fetchDetails.mockRejectedValueOnce(
      new ChannelError("no scope", ChannelErrorCategory.AUTH_FAILED),
    )

    await channelPostService.resolveForComment(tiktokInput)

    expect(mocks.loggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        category: ChannelErrorCategory.AUTH_FAILED,
        channel: "tiktok",
        channelPostId: "post-1",
        externalPostId: "1780",
      }),
      "channel-post: failed to fetch post metadata",
    )
  })
})
