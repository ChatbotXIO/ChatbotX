// @vitest-environment node
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => {
  const repo = {
    findById: vi.fn(),
    findTriggerMessage: vi.fn(),
    listByConversation: vi.fn(),
    listByContactInbox: vi.fn(),
  }
  return {
    repo,
    createMessageRepository: vi.fn().mockResolvedValue(repo),
    getSafeSinceTime: vi.fn((value: Date | undefined) => value),
    resolveTenantSettings: vi
      .fn()
      .mockResolvedValue({ storageUrl: "https://storage.example.com" }),
    contactInboxService: {
      findByUncached: vi.fn().mockResolvedValue(null),
      findManyByIds: vi.fn().mockResolvedValue([]),
      findRecentByContactId: vi.fn().mockResolvedValue(null),
    },
    signMediaToken: vi.fn().mockResolvedValue("signed-media-token"),
    uploader: { getPresignedDownload: vi.fn() },
  }
})

vi.mock("@chatbotx.io/encryption", () => ({
  signMediaToken: mocks.signMediaToken,
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  createMessageRepository: mocks.createMessageRepository,
  getSafeSinceTime: mocks.getSafeSinceTime,
}))

vi.mock("@chatbotx.io/filesystem", () => ({
  uploader: mocks.uploader,
}))

vi.mock("../src/platform/settings", () => ({
  resolveTenantSettings: mocks.resolveTenantSettings,
  resolveWorkspaceAppUrl: vi.fn(async () => "https://app.example.com"),
}))

vi.mock("../src/contact-inbox/service", () => ({
  contactInboxService: mocks.contactInboxService,
}))

vi.mock("../src/keys", () => ({
  keys: () => ({ NEXT_PUBLIC_BUILDER_URL: "https://app.example.com" }),
}))

const {
  findByIdWithUrls,
  findForContact,
  listForConversation,
  withResolvedAttachmentUrls,
} = await import("../src/message/list-for-conversation")

describe("message list-for-conversation", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createMessageRepository.mockResolvedValue(mocks.repo)
    mocks.resolveTenantSettings.mockResolvedValue({
      storageUrl: "https://storage.example.com",
    })
    mocks.contactInboxService.findManyByIds.mockResolvedValue([])
    mocks.repo.listByConversation.mockResolvedValue({
      data: [],
      nextCursor: null,
    })
    mocks.repo.listByContactInbox.mockResolvedValue({
      data: [],
      nextCursor: null,
    })
    mocks.repo.findById.mockResolvedValue({
      id: "msg-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      attachments: [],
    })
    mocks.repo.findTriggerMessage.mockResolvedValue({
      id: "msg-1",
      workspaceId: "ws-1",
      conversationId: "conv-1",
      attachments: [],
    })
  })

  describe("findByIdWithUrls", () => {
    test("scopes repository lookup by workspaceId", async () => {
      const createdAt = new Date("2026-06-01T00:00:00Z")

      await findByIdWithUrls({ id: "msg-1", workspaceId: "ws-1", createdAt })

      expect(mocks.repo.findById).toHaveBeenCalledWith({
        id: "msg-1",
        createdAt,
        workspaceId: "ws-1",
        conversationId: undefined,
      })
    })

    test("filters the lookup by conversationId, so a twin of another conversation is not returned", async () => {
      const createdAt = new Date("2026-06-01T00:00:00Z")

      await findByIdWithUrls({
        id: "msg-1",
        workspaceId: "ws-1",
        createdAt,
        conversationId: "conv-1",
      })

      expect(mocks.repo.findById).toHaveBeenCalledWith({
        id: "msg-1",
        createdAt,
        workspaceId: "ws-1",
        conversationId: "conv-1",
      })
    })

    test("throws when no message is found", async () => {
      mocks.repo.findById.mockResolvedValue(null)

      await expect(
        findByIdWithUrls({
          id: "missing",
          workspaceId: "ws-1",
          createdAt: new Date(),
        }),
      ).rejects.toThrow()
    })
  })

  describe("findForContact", () => {
    test("uses conversation-scoped lookup with no guessed lower bound", async () => {
      mocks.repo.findById.mockRejectedValue(new Error("unscoped lookup"))

      await findForContact({
        messageId: "msg-1",
        conversationId: "conv-1",
        workspaceId: "ws-1",
      })

      expect(mocks.repo.findTriggerMessage).toHaveBeenCalledWith({
        id: "msg-1",
        conversationId: "conv-1",
        workspaceId: "ws-1",
      })
      expect(mocks.repo.findById).not.toHaveBeenCalled()
    })

    test("throws when no message is found", async () => {
      mocks.repo.findTriggerMessage.mockResolvedValue(null)

      await expect(
        findForContact({
          messageId: "missing",
          conversationId: "conv-1",
          workspaceId: "ws-1",
        }),
      ).rejects.toThrow()
    })
  })

  describe("listForConversation", () => {
    test("a conversation page is read by conversation, scoped by workspace, with no default cursor and no time bound", async () => {
      await listForConversation({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        limit: 20,
      })

      // A default cursor taken from `ContactInbox.lastMessageAt` could be older
      // than a stored message and hide it; a time bound taken from the
      // conversation's `createdAt` would hide imported history older than it.
      expect(mocks.repo.listByConversation).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: undefined,
        pagination: { cursor: undefined, limit: 20 },
      })
      expect(
        mocks.contactInboxService.findRecentByContactId,
      ).not.toHaveBeenCalled()
    })

    test("a client cursor is passed through unchanged", async () => {
      const cursor = {
        createdAt: new Date("2026-06-10T15:42:00.123Z"),
        createdAtText: "2026-06-10T15:42:00.123456Z",
        id: "9",
      }

      await listForConversation({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        cursor,
        limit: 20,
      })

      expect(
        mocks.repo.listByConversation.mock.calls[0]?.[0].pagination.cursor,
      ).toBe(cursor)
    })

    test("a contactInboxId narrows a conversation query", async () => {
      await listForConversation({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        contactInboxId: "ci-2",
        limit: 20,
      })

      expect(mocks.repo.listByConversation).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: "ws-1",
          conversationId: "conv-1",
          contactInboxId: "ci-2",
        }),
      )
    })

    test("a contact inbox with no conversation is read across every database", async () => {
      await listForConversation({
        workspaceId: "ws-1",
        contactInboxId: "ci-2",
        limit: 20,
      })

      expect(mocks.repo.listByConversation).not.toHaveBeenCalled()
      expect(mocks.repo.listByContactInbox).toHaveBeenCalledWith({
        workspaceId: "ws-1",
        contactInboxId: "ci-2",
        pagination: { cursor: undefined, limit: 20 },
      })
    })

    test("rejects a listing with neither a conversation nor a contact inbox", async () => {
      await expect(
        listForConversation({ workspaceId: "ws-1", limit: 20 }),
      ).rejects.toThrow("A conversation or a contact inbox is required")
      expect(mocks.repo.listByConversation).not.toHaveBeenCalled()
    })

    test.each([
      "messenger",
      "instagram",
    ])("returns a signed proxy URL for a pending %s attachment", async (channel) => {
      mocks.contactInboxService.findManyByIds.mockResolvedValue([
        { id: "ci-1", channel },
      ])
      mocks.repo.listByConversation.mockResolvedValue({
        data: [
          {
            id: "msg-1",
            contactInboxId: "ci-1",
            attachments: [
              { id: "att-1", originPath: "https://graph.example/a.png" },
            ],
          },
        ],
        nextCursor: null,
      })

      const result = await listForConversation({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        limit: 20,
      })

      expect(result.data[0].attachments[0].url).toBe(
        "https://app.example.com/media/attachment/signed-media-token",
      )
      expect(mocks.uploader.getPresignedDownload).not.toHaveBeenCalled()
    })

    test("resolves a freshly saved message's pending attachment to the proxy URL without any DB read", async () => {
      const message = {
        id: "msg-1",
        contactInboxId: "ci-1",
        createdAt: new Date("2026-10-14T01:00:00.000Z"),
        attachments: [
          { id: "att-1", originPath: "https://graph.example/a.png" },
          { id: "att-2", originPath: "workspace/messenger/ws-1/x/y.jpg" },
        ],
      }
      mocks.uploader.getPresignedDownload.mockResolvedValue(
        "https://signed.example/y.jpg",
      )

      const result = await withResolvedAttachmentUrls(message as never, {
        channel: "messenger",
        workspaceId: "ws-1",
      })

      expect(result.attachments.map((attachment) => attachment.url)).toEqual([
        "https://app.example.com/media/attachment/signed-media-token",
        "https://signed.example/y.jpg",
      ])
      expect(mocks.createMessageRepository).not.toHaveBeenCalled()
      expect(mocks.contactInboxService.findManyByIds).not.toHaveBeenCalled()
    })

    test("returns null for a permanently failed attachment", async () => {
      mocks.contactInboxService.findManyByIds.mockResolvedValue([
        { id: "ci-1", channel: "messenger" },
      ])
      mocks.repo.listByConversation.mockResolvedValue({
        data: [
          {
            id: "msg-1",
            contactInboxId: "ci-1",
            attachments: [{ id: "att-1", originPath: "failed:unresolvable" }],
          },
        ],
        nextCursor: null,
      })

      const result = await listForConversation({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        limit: 20,
      })

      expect(result.data[0].attachments[0].url).toBeNull()
      expect(result.data[0].attachments[0].fallbackUrl).toBeNull()
      expect(mocks.uploader.getPresignedDownload).not.toHaveBeenCalled()
    })

    test("attaches a proxy fallback URL to a stored hydration-channel attachment", async () => {
      mocks.uploader.getPresignedDownload.mockResolvedValue(
        "https://signed.example.com/file",
      )
      mocks.contactInboxService.findManyByIds.mockResolvedValue([
        { id: "ci-1", channel: "messenger" },
      ])
      mocks.repo.listByConversation.mockResolvedValue({
        data: [
          {
            id: "msg-1",
            contactInboxId: "ci-1",
            attachments: [
              { id: "att-1", originPath: "workspace/ws-1/files/a.png" },
            ],
          },
        ],
        nextCursor: null,
      })

      const result = await listForConversation({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        limit: 20,
      })

      expect(result.data[0].attachments[0].url).toBe(
        "https://signed.example.com/file",
      )
      expect(result.data[0].attachments[0].fallbackUrl).toBe(
        "https://app.example.com/media/attachment/signed-media-token",
      )
    })

    test("keeps the primary URL when signing the fallback URL fails", async () => {
      mocks.uploader.getPresignedDownload.mockResolvedValue(
        "https://signed.example.com/file",
      )
      mocks.signMediaToken.mockRejectedValueOnce(new Error("signer down"))
      mocks.contactInboxService.findManyByIds.mockResolvedValue([
        { id: "ci-1", channel: "messenger" },
      ])
      mocks.repo.listByConversation.mockResolvedValue({
        data: [
          {
            id: "msg-1",
            contactInboxId: "ci-1",
            attachments: [
              { id: "att-1", originPath: "workspace/ws-1/files/a.png" },
            ],
          },
        ],
        nextCursor: null,
      })

      const result = await listForConversation({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        limit: 20,
      })

      expect(result.data[0].attachments[0].url).toBe(
        "https://signed.example.com/file",
      )
      expect(result.data[0].attachments[0].fallbackUrl).toBeNull()
    })

    test.each([
      "tiktok",
      "api",
    ])("keeps an absolute HTTP originPath unchanged for the %s channel", async (channel) => {
      const originPath = "http://media.example.com/external.png"
      mocks.contactInboxService.findManyByIds.mockResolvedValue([
        { id: "ci-1", channel },
      ])
      mocks.repo.listByConversation.mockResolvedValue({
        data: [
          {
            id: "msg-1",
            contactInboxId: "ci-1",
            attachments: [{ id: "att-1", originPath }],
          },
        ],
        nextCursor: null,
      })

      const result = await listForConversation({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        limit: 20,
      })

      expect(result.data[0].attachments[0].url).toBe(originPath)
      expect(mocks.uploader.getPresignedDownload).not.toHaveBeenCalled()
    })

    test("presigns a stored attachment via the uploader", async () => {
      mocks.uploader.getPresignedDownload.mockResolvedValue(
        "https://signed.example.com/file",
      )
      mocks.repo.listByConversation.mockResolvedValue({
        data: [
          {
            id: "msg-1",
            contactInboxId: "ci-1",
            attachments: [{ id: "att-1", originPath: "ws-1/files/a.png" }],
          },
        ],
        nextCursor: null,
      })
      mocks.contactInboxService.findManyByIds.mockResolvedValue([
        { id: "ci-1", channel: "messenger" },
      ])

      const result = await listForConversation({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        limit: 20,
      })

      expect(mocks.uploader.getPresignedDownload).toHaveBeenCalledWith(
        "ws-1/files/a.png",
      )
      expect(result.data[0].attachments[0].url).toBe(
        "https://signed.example.com/file",
      )
    })

    test("omits an attachment whose presigning fails instead of failing the page", async () => {
      mocks.uploader.getPresignedDownload.mockRejectedValue(
        new Error("signer down"),
      )
      mocks.repo.listByConversation.mockResolvedValue({
        data: [
          {
            id: "msg-1",
            contactInboxId: "ci-1",
            attachments: [{ id: "att-1", originPath: "ws-1/files/a.png" }],
          },
        ],
        nextCursor: null,
      })
      mocks.contactInboxService.findManyByIds.mockResolvedValue([
        { id: "ci-1", channel: "messenger" },
      ])

      const result = await listForConversation({
        workspaceId: "ws-1",
        conversationId: "conv-1",
        limit: 20,
      })

      expect(result.data[0].attachments[0].url).toBeNull()
    })
  })
})
