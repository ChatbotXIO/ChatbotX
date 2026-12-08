import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  buildPostAuthorAvatarUrls: vi.fn(),
  ensureMany: vi.fn(),
  fetchPictureUrl: vi.fn(),
  findById: vi.fn(),
  loadPublishCredentials: vi.fn(),
  lowQueueAdd: vi.fn(),
  recordAvatarFetch: vi.fn(),
  rehostMetaPicture: vi.fn(),
  resolveInboxDestinations: vi.fn(),
  resolveTenantSettings: vi.fn(),
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  channelPostAuthorKey: (author: { externalId: string; inboxId: string }) =>
    `${author.inboxId}:${author.externalId}`,
  channelPostAuthorRepository: {
    ensureMany: mocks.ensureMany,
    findById: mocks.findById,
    recordAvatarFetch: mocks.recordAvatarFetch,
  },
}))
vi.mock("@chatbotx.io/worker-config", () => ({
  LowJobAction: { refreshPostAuthorAvatar: "refreshPostAuthorAvatar" },
  lowQueue: { add: mocks.lowQueueAdd },
}))
vi.mock("../src/logger", () => ({ logger: { warn: vi.fn() } }))
vi.mock("../src/platform/settings", () => ({
  resolveTenantSettings: mocks.resolveTenantSettings,
}))
vi.mock("../src/utils", () => ({
  getPublicFileUrl: (path: string, storageUrl: string) =>
    `${storageUrl}/${path}`,
}))
vi.mock("../src/publish-destination/avatar-url", () => ({
  buildPostAuthorAvatarUrls: mocks.buildPostAuthorAvatarUrls,
}))
vi.mock("../src/publish-destination/credentials", () => ({
  loadPublishCredentials: mocks.loadPublishCredentials,
}))
vi.mock("../src/publish-destination/service", () => ({
  publishDestinationService: {
    resolveInboxDestinations: mocks.resolveInboxDestinations,
  },
}))
vi.mock("../src/publish-destination/avatar", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../src/publish-destination/avatar")
  >()),
  rehostMetaPicture: mocks.rehostMetaPicture,
}))

const { channelPostAuthorAvatarService } = await import(
  "../src/channel-post/author-avatar.service"
)

const NOW = new Date("2026-12-01T00:00:00.000Z")
const DAY_MS = 24 * 60 * 60 * 1000
const CDN_URL = "https://scontent.xx.fbcdn.net/v/t1/creator.jpg"
const ops = { fetchPictureUrl: mocks.fetchPictureUrl }
const ref = { channelPostAuthorId: "a-1", workspaceId: "ws-1" }

const authorRow = (overrides: Record<string, unknown> = {}) => ({
  avatar: null,
  avatarFetchedAt: null,
  externalId: "u-1",
  id: "a-1",
  inboxId: "10",
  ...overrides,
})

const facebookCredentials = {
  credentials: {
    accessToken: "page-token",
    fence: { kind: "inbox" },
    publisherKey: "facebook",
  },
  ok: true,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.resolveTenantSettings.mockResolvedValue({ storageUrl: "https://s3" })
  mocks.buildPostAuthorAvatarUrls.mockImplementation(
    ({ channelPostAuthorIds }: { channelPostAuthorIds: string[] }) =>
      Promise.resolve(
        new Map(channelPostAuthorIds.map((id) => [id, `https://app/p/${id}`])),
      ),
  )
  mocks.resolveInboxDestinations.mockResolvedValue(new Map([["10", "pd-1"]]))
  mocks.loadPublishCredentials.mockResolvedValue(facebookCredentials)
  mocks.recordAvatarFetch.mockResolvedValue(true)
  mocks.lowQueueAdd.mockResolvedValue(undefined)
})

describe("listAvatarUrls", () => {
  test("serves a stored copy, a signed link for a never-fetched creator, and nothing after a recent miss", async () => {
    mocks.ensureMany.mockResolvedValue([
      authorRow({ avatar: "public/a.jpg", externalId: "u-1", id: "a-1" }),
      authorRow({ externalId: "u-2", id: "a-2" }),
      authorRow({
        avatarFetchedAt: new Date(),
        externalId: "u-3",
        id: "a-3",
      }),
    ])

    const urls = await channelPostAuthorAvatarService.listAvatarUrls({
      authors: [
        { externalId: "u-1", inboxId: "10" },
        { externalId: "u-2", inboxId: "10" },
        { externalId: "u-3", inboxId: "10" },
      ],
      workspaceId: "ws-1",
    })

    expect(mocks.buildPostAuthorAvatarUrls).toHaveBeenCalledWith({
      channelPostAuthorIds: ["a-2"],
      workspaceId: "ws-1",
    })
    expect(Object.fromEntries(urls)).toEqual({
      "10:u-1": "https://s3/public/a.jpg",
      "10:u-2": "https://app/p/a-2",
    })
  })

  test("never fails the posts list when the creator table cannot be read", async () => {
    mocks.ensureMany.mockRejectedValue(
      new Error('relation "ChannelPostAuthor" does not exist'),
    )

    const urls = await channelPostAuthorAvatarService.listAvatarUrls({
      authors: [{ externalId: "u-1", inboxId: "10" }],
      workspaceId: "ws-1",
    })

    expect(urls.size).toBe(0)
  })

  test("reads nothing more when no creator has a row", async () => {
    mocks.ensureMany.mockResolvedValue([])

    const urls = await channelPostAuthorAvatarService.listAvatarUrls({
      authors: [],
      workspaceId: "ws-1",
    })

    expect(urls.size).toBe(0)
    expect(mocks.resolveTenantSettings).not.toHaveBeenCalled()
  })
})

describe("resolveForView", () => {
  test("is null for a row of another workspace", async () => {
    mocks.findById.mockResolvedValue(null)

    expect(
      await channelPostAuthorAvatarService.resolveForView(ref, ops, NOW),
    ).toBeNull()
  })

  test("serves the stored copy without calling the network", async () => {
    mocks.findById.mockResolvedValue(authorRow({ avatar: "public/a.jpg" }))

    expect(
      await channelPostAuthorAvatarService.resolveForView(ref, ops, NOW),
    ).toEqual({ kind: "stored", path: "public/a.jpg" })
    expect(mocks.fetchPictureUrl).not.toHaveBeenCalled()
  })

  test("serves the placeholder after a recent fetch, without calling the network", async () => {
    mocks.findById.mockResolvedValue(
      authorRow({ avatarFetchedAt: new Date(NOW.getTime() - DAY_MS) }),
    )

    expect(
      await channelPostAuthorAvatarService.resolveForView(ref, ops, NOW),
    ).toEqual({ kind: "placeholder" })
    expect(mocks.fetchPictureUrl).not.toHaveBeenCalled()
  })

  test("resolves the picture live with the inbox token and asks the job to store it", async () => {
    mocks.findById.mockResolvedValue(authorRow())
    mocks.fetchPictureUrl.mockResolvedValue(CDN_URL)

    expect(
      await channelPostAuthorAvatarService.resolveForView(ref, ops, NOW),
    ).toEqual({ kind: "fresh", url: CDN_URL })
    expect(mocks.fetchPictureUrl).toHaveBeenCalledWith({
      accessToken: "page-token",
      authorExternalId: "u-1",
      publisherKey: "facebook",
    })
    expect(mocks.lowQueueAdd).toHaveBeenCalledWith(
      "refreshPostAuthorAvatar",
      {
        data: { channelPostAuthorId: "a-1", workspaceId: "ws-1" },
        type: "refreshPostAuthorAvatar",
      },
      expect.objectContaining({ jobId: "refresh-post-author-avatar-a-1" }),
    )
  })

  test("records a creator without a picture so the next views skip the network", async () => {
    mocks.findById.mockResolvedValue(authorRow())
    mocks.fetchPictureUrl.mockResolvedValue(null)

    expect(
      await channelPostAuthorAvatarService.resolveForView(ref, ops, NOW),
    ).toEqual({ kind: "placeholder" })
    expect(mocks.recordAvatarFetch).toHaveBeenCalledWith({
      avatar: null,
      fetchedAt: NOW,
      id: "a-1",
      workspaceId: "ws-1",
    })
  })

  test("never redirects to a URL off Meta's CDN", async () => {
    mocks.findById.mockResolvedValue(authorRow())
    mocks.fetchPictureUrl.mockResolvedValue("https://evil.example/a.jpg")

    expect(
      await channelPostAuthorAvatarService.resolveForView(ref, ops, NOW),
    ).toEqual({ kind: "placeholder" })
    expect(mocks.lowQueueAdd).not.toHaveBeenCalled()
  })

  test("serves the placeholder and retries a day later when the inbox has no usable token", async () => {
    mocks.findById.mockResolvedValue(authorRow())
    mocks.loadPublishCredentials.mockResolvedValue({ ok: false })

    expect(
      await channelPostAuthorAvatarService.resolveForView(ref, ops, NOW),
    ).toEqual({ kind: "placeholder" })
    expect(mocks.fetchPictureUrl).not.toHaveBeenCalled()
    const [{ fetchedAt }] = mocks.recordAvatarFetch.mock.calls[0]
    // Back-dated: stale again one day from now, not seven.
    expect(NOW.getTime() - fetchedAt.getTime()).toBe(6 * DAY_MS)
  })

  test("serves the placeholder when the network call fails", async () => {
    mocks.findById.mockResolvedValue(authorRow())
    mocks.fetchPictureUrl.mockRejectedValue(new Error("Graph down"))

    expect(
      await channelPostAuthorAvatarService.resolveForView(ref, ops, NOW),
    ).toEqual({ kind: "placeholder" })
    expect(mocks.recordAvatarFetch).toHaveBeenCalledTimes(1)
  })
})

describe("refresh", () => {
  test("re-hosts the picture under the workspace and stores its path", async () => {
    mocks.findById.mockResolvedValue(authorRow())
    mocks.fetchPictureUrl.mockResolvedValue(CDN_URL)
    mocks.rehostMetaPicture.mockResolvedValue("public/space/ws-1/x.jpg")

    expect(await channelPostAuthorAvatarService.refresh(ref, ops, NOW)).toBe(
      "stored",
    )
    expect(mocks.rehostMetaPicture).toHaveBeenCalledWith({
      storagePath: "public/space/ws-1/post-authors/a-1",
      url: CDN_URL,
    })
    expect(mocks.recordAvatarFetch).toHaveBeenCalledWith({
      avatar: "public/space/ws-1/x.jpg",
      fetchedAt: NOW,
      id: "a-1",
      workspaceId: "ws-1",
    })
  })

  test("records no picture when the creator has none", async () => {
    mocks.findById.mockResolvedValue(authorRow())
    mocks.fetchPictureUrl.mockResolvedValue(null)

    expect(await channelPostAuthorAvatarService.refresh(ref, ops, NOW)).toBe(
      "noPicture",
    )
    expect(mocks.rehostMetaPicture).not.toHaveBeenCalled()
  })

  test("keeps the last picture and retries a day later when storing fails", async () => {
    mocks.findById.mockResolvedValue(authorRow())
    mocks.fetchPictureUrl.mockResolvedValue(CDN_URL)
    mocks.rehostMetaPicture.mockRejectedValue(new Error("S3 down"))

    expect(await channelPostAuthorAvatarService.refresh(ref, ops, NOW)).toBe(
      "failed",
    )
    const [{ avatar, fetchedAt }] = mocks.recordAvatarFetch.mock.calls[0]
    expect(avatar).toBeNull()
    expect(NOW.getTime() - fetchedAt.getTime()).toBe(6 * DAY_MS)
  })

  test("skips a row that no longer exists", async () => {
    mocks.findById.mockResolvedValue(null)

    expect(await channelPostAuthorAvatarService.refresh(ref, ops, NOW)).toBe(
      "skipped",
    )
    expect(mocks.recordAvatarFetch).not.toHaveBeenCalled()
  })
})

describe("enqueueRefresh", () => {
  test("never throws when the queue is down", async () => {
    mocks.lowQueueAdd.mockRejectedValue(new Error("redis down"))

    await expect(
      channelPostAuthorAvatarService.enqueueRefresh({
        channelPostAuthorIds: ["a-1", "a-1"],
        workspaceId: "ws-1",
      }),
    ).resolves.toBeUndefined()
    expect(mocks.lowQueueAdd).toHaveBeenCalledTimes(1)
  })
})
