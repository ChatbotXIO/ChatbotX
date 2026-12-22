// @vitest-environment node

import { endOfHour } from "date-fns"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => {
  const repo = {
    findLastByConversation: vi.fn().mockResolvedValue([]),
    findLastByConversations: vi.fn().mockResolvedValue(new Map()),
  }
  return {
    assertCurrentUserCanAccessChatbot: vi.fn().mockResolvedValue(undefined),
    createMessageRepository: vi.fn().mockResolvedValue(repo),
    listInboxPage: vi.fn().mockResolvedValue({ rows: [], nextCursor: null }),
    findWithFullRelations: vi.fn().mockResolvedValue(null),
    findWithInboxByIds: vi.fn().mockResolvedValue([]),
    // Identity mock: resolveLastMessageSinceTime's output becomes exactly the
    // anchor it was given, so assertions can compare sinceTime straight
    // against each conversation's own lastActivityAt.
    getSafeSinceTime: vi.fn((value: Date | undefined) => value),
    notFoundException: (message: string) => new Error(message),
    resolveTenantSettings: vi.fn(async () => ({
      storageUrl: "https://cdn.example.com",
    })),
    resolveContactAvatarUrl: vi.fn(
      async (
        input: {
          contact: { avatar: string | null }
          contactInboxes?: readonly { id: string; channel: string }[]
        },
        finalize: (key: string) => string | Promise<string>,
      ): Promise<string | null> =>
        input.contact.avatar
          ? await finalize(input.contact.avatar)
          : `https://app.example.com/media/avatar/${input.contactInboxes?.at(-1)?.id}`,
    ),
    repo,
  }
})

vi.mock("@chatbotx.io/business", () => ({
  listInboxPage: mocks.listInboxPage,
  reviewService: { findWithInboxByIds: mocks.findWithInboxByIds },
  conversationService: {
    findWithFullRelations: mocks.findWithFullRelations,
  },
  resolveContactAvatarUrl: mocks.resolveContactAvatarUrl,
  resolveTenantSettings: mocks.resolveTenantSettings,
  tagService: { listTagPreviewsByContactIds: vi.fn(async () => new Map()) },
}))
vi.mock("@chatbotx.io/business/utils", () => ({
  toPublicStorageUrl: (key: string, base: string) => `${base}/${key}`,
}))

vi.mock("@chatbotx.io/business/errors", () => ({
  ChatbotXException: class ChatbotXException extends Error {
    code: string
    status: number

    constructor(message: string, code: string, status: number) {
      super(message)
      this.code = code
      this.status = status
    }
  },
  notFoundException: mocks.notFoundException,
}))

vi.mock("@chatbotx.io/database/repositories", () => ({
  contactInboxOperationalColumns: { sourceIdentityHistory: false },
  recentParticipantsRelation: { limit: 3 },
  createMessageRepository: mocks.createMessageRepository,
  getSafeSinceTime: mocks.getSafeSinceTime,
}))

vi.mock("@/lib/auth/utils", () => ({
  assertCurrentUserCanAccessChatbot: mocks.assertCurrentUserCanAccessChatbot,
}))

const { listConversations, findConversation } = await import(
  "../src/features/conversations/queries/list-conversations.query"
)

describe("listConversations / findConversation last-message sinceTime", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createMessageRepository.mockResolvedValue(mocks.repo)
    mocks.repo.findLastByConversation.mockResolvedValue([])
    mocks.repo.findLastByConversations.mockResolvedValue(new Map())
  })

  test("anchors each conversation's sinceTime on its own lastActivityAt, not a shared contactInbox anchor", async () => {
    // Same contact, same shared ContactInbox (its lastMessageAt would reflect
    // whichever conversation was most recently active — irrelevant here since
    // the fix no longer reads it at all), but two conversations with
    // different lastActivityAt: an older comment thread and a newer DM.
    const sharedContactInbox = {
      id: "ci-1",
      contactId: "contact-1",
      lastMessageAt: new Date("2026-06-10T00:00:00Z"),
      inbox: { name: "Page", status: "connected" },
    }
    const olderCommentConversation = {
      id: "conv-comment",
      contactId: "contact-1",
      lastActivityAt: new Date("2026-01-01T00:00:00Z"),
      contactInboxes: [sharedContactInbox],
      contact: null,
      assignedUser: null,
      assignedInboxTeam: null,
      conversationParticipants: [],
    }
    const newerDmConversation = {
      id: "conv-dm",
      contactId: "contact-1",
      lastActivityAt: new Date("2026-06-10T00:00:00Z"),
      contactInboxes: [sharedContactInbox],
      contact: null,
      assignedUser: null,
      assignedInboxTeam: null,
      conversationParticipants: [],
    }
    mocks.listInboxPage.mockResolvedValue({
      rows: [olderCommentConversation, newerDmConversation],
      nextCursor: null,
    })

    await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(mocks.repo.findLastByConversations).toHaveBeenCalledTimes(1)
    expect(mocks.repo.findLastByConversations).toHaveBeenCalledWith(
      [
        {
          conversationId: "conv-comment",
          sinceTime: olderCommentConversation.lastActivityAt,
        },
        {
          conversationId: "conv-dm",
          sinceTime: newerDmConversation.lastActivityAt,
        },
      ],
      { workspaceId: "ws-1" },
    )
    expect(mocks.repo.findLastByConversation).not.toHaveBeenCalled()
  })

  test("findConversation anchors sinceTime on the conversation's own lastActivityAt", async () => {
    const conversation = {
      id: "conv-comment",
      workspaceId: "ws-1",
      contactId: "contact-1",
      lastActivityAt: new Date("2026-01-01T00:00:00Z"),
      conversationParticipants: [],
      contactInboxes: [
        {
          id: "ci-1",
          contactId: "contact-1",
          lastMessageAt: new Date("2026-06-10T00:00:00Z"),
          inbox: { name: "Page", status: "connected" },
        },
      ],
    }
    mocks.findWithFullRelations.mockResolvedValue(conversation)

    await findConversation(
      { id: "conv-comment", workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(mocks.repo.findLastByConversation).toHaveBeenCalledWith(
      "conv-comment",
      expect.objectContaining({
        sinceTime: endOfHour(conversation.lastActivityAt),
      }),
    )
  })
})

describe("listConversations / findConversation attachment count", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createMessageRepository.mockResolvedValue(mocks.repo)
    mocks.repo.findLastByConversation.mockResolvedValue([])
    mocks.repo.findLastByConversations.mockResolvedValue(new Map())
  })

  test("listConversations reads every last message in one batch call, mapped by id", async () => {
    const row = (id: string) => ({
      id,
      contactId: "contact-1",
      lastActivityAt: new Date("2026-01-01T00:00:00Z"),
      contactInboxes: [],
      contact: null,
      assignedUser: null,
      assignedInboxTeam: null,
      conversationParticipants: [],
    })
    mocks.listInboxPage.mockResolvedValue({
      rows: [row("conv-1"), row("conv-2")],
      nextCursor: null,
    })
    mocks.repo.findLastByConversations.mockResolvedValue(
      new Map([
        ["conv-2", { id: "msg-2", attachmentCount: 0 }],
        ["conv-1", null],
      ]),
    )

    const result = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(mocks.repo.findLastByConversations).toHaveBeenCalledTimes(1)
    expect(mocks.repo.findLastByConversation).not.toHaveBeenCalled()
    expect(result.data.map((c) => c.messages.map((m) => m.id))).toEqual([
      [],
      ["msg-2"],
    ])
  })

  test("listConversations loads the assigned user without the secret column", async () => {
    mocks.listInboxPage.mockResolvedValue({ rows: [], nextCursor: null })

    await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(mocks.listInboxPage.mock.calls[0]?.[0]?.with.assignedUser).toEqual({
      columns: { connectionAuthorizations: false },
    })
  })

  describe("recentParticipants", () => {
    const repliedAt = new Date("2026-11-20T10:00:00Z")
    const participant = (userId: string, overrides = {}) => ({
      userId,
      lastRepliedAt: repliedAt,
      user: {
        id: userId,
        name: `Name ${userId}`,
        image: null,
      },
      ...overrides,
    })
    const row = (conversationParticipants: unknown[]) => ({
      id: "conv-1",
      workspaceId: "ws-1",
      contactId: "contact-1",
      lastActivityAt: new Date("2026-01-01T00:00:00Z"),
      contactInboxes: [],
      assignedUser: null,
      assignedInboxTeam: null,
      conversationParticipants,
    })

    test("listConversations loads the shared preview relation in the same statement", async () => {
      mocks.listInboxPage.mockResolvedValue({ rows: [], nextCursor: null })

      await listConversations(
        { workspaceId: "ws-1" },
        { includeEmailAndPhone: true },
      )

      expect(
        mocks.listInboxPage.mock.calls[0]?.[0]?.with.conversationParticipants,
      ).toEqual({ limit: 3 })
    })

    test("maps the relation to a flat recentParticipants list and drops the raw key", async () => {
      mocks.listInboxPage.mockResolvedValue({
        rows: [row([participant("u-1"), participant("u-2")])],
        nextCursor: null,
      })

      const result = await listConversations(
        { workspaceId: "ws-1" },
        { includeEmailAndPhone: true },
      )

      expect(result.data[0]?.recentParticipants).toEqual([
        {
          userId: "u-1",
          name: "Name u-1",
          image: null,
          lastRepliedAt: repliedAt,
        },
        {
          userId: "u-2",
          name: "Name u-2",
          image: null,
          lastRepliedAt: repliedAt,
        },
      ])
      expect(result.data[0]).not.toHaveProperty("conversationParticipants")
    })

    test("the compact view carries the same recentParticipants", async () => {
      mocks.listInboxPage.mockResolvedValue({
        rows: [row([participant("u-1")])],
        nextCursor: null,
      })

      const result = await listConversations(
        { workspaceId: "ws-1" },
        { includeEmailAndPhone: true, view: "compact" },
      )

      expect(result.data[0]?.recentParticipants).toHaveLength(1)
    })

    test("a conversation nobody replied in has an empty list", async () => {
      mocks.listInboxPage.mockResolvedValue({
        rows: [row([])],
        nextCursor: null,
      })

      const result = await listConversations(
        { workspaceId: "ws-1" },
        { includeEmailAndPhone: true },
      )

      expect(result.data[0]?.recentParticipants).toEqual([])
    })

    test("skips a row without its member or reply time", async () => {
      mocks.listInboxPage.mockResolvedValue({
        rows: [
          row([
            participant("u-1", { user: null }),
            participant("u-2", { lastRepliedAt: null }),
            participant("u-3"),
          ]),
        ],
        nextCursor: null,
      })

      const result = await listConversations(
        { workspaceId: "ws-1" },
        { includeEmailAndPhone: true },
      )

      expect(result.data[0]?.recentParticipants.map((p) => p.userId)).toEqual([
        "u-3",
      ])
    })

    test("findConversation returns recentParticipants too", async () => {
      mocks.findWithFullRelations.mockResolvedValue({
        ...row([participant("u-1")]),
        contact: null,
      })

      const result = await findConversation(
        { id: "conv-1", workspaceId: "ws-1" },
        { includeEmailAndPhone: true },
      )

      expect(result.data.recentParticipants.map((p) => p.userId)).toEqual([
        "u-1",
      ])
      expect(result.data).not.toHaveProperty("conversationParticipants")
    })
  })

  test("findConversation requests attachmentCountOnly instead of full attachment rows", async () => {
    const conversation = {
      id: "conv-1",
      workspaceId: "ws-1",
      contactId: "contact-1",
      lastActivityAt: new Date("2026-01-01T00:00:00Z"),
      contactInboxes: [],
      conversationParticipants: [],
    }
    mocks.findWithFullRelations.mockResolvedValue(conversation)

    await findConversation(
      { id: "conv-1", workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(mocks.repo.findLastByConversation).toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({ attachmentCountOnly: true }),
    )
    expect(mocks.repo.findLastByConversation).not.toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({ withAttachments: true }),
    )
  })

  test.each([
    [false, { email: null, phoneNumber: null }],
    [true, { email: "a@b.c", phoneNumber: "+84900000000" }],
  ])("list and find mask the contact's email and phone unless allowed (includeEmailAndPhone=%s)", async (includeEmailAndPhone, expected) => {
    const conversation = {
      id: "conv-1",
      workspaceId: "ws-1",
      contactId: "contact-1",
      lastActivityAt: new Date("2026-01-01T00:00:00Z"),
      contactInboxes: [],
      contact: {
        id: "contact-1",
        avatar: null,
        email: "a@b.c",
        phoneNumber: "+84900000000",
      },
      assignedUser: null,
      assignedInboxTeam: null,
      conversationParticipants: [],
    }
    mocks.listInboxPage.mockResolvedValue({
      rows: [conversation],
      nextCursor: null,
    })
    mocks.findWithFullRelations.mockResolvedValue(conversation)

    const listed = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone },
    )
    const found = await findConversation(
      { id: "conv-1", workspaceId: "ws-1" },
      { includeEmailAndPhone },
    )

    expect(listed.data[0]?.contact).toMatchObject(expected)
    expect(found.data.contact).toMatchObject(expected)
  })

  test("propagates attachmentCount from the repository into the response", async () => {
    const conversation = {
      id: "conv-1",
      contactId: "contact-1",
      lastActivityAt: new Date("2026-01-01T00:00:00Z"),
      contactInboxes: [],
      contact: null,
      assignedUser: null,
      assignedInboxTeam: null,
      conversationParticipants: [],
    }
    mocks.listInboxPage.mockResolvedValue({
      rows: [conversation],
      nextCursor: null,
    })
    mocks.repo.findLastByConversations.mockResolvedValue(
      new Map([
        [
          "conv-1",
          { id: "msg-1", text: "", attachmentCount: 2, attachments: [] },
        ],
      ]),
    )

    const result = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(result.data[0]?.messages[0]?.attachmentCount).toBe(2)
  })

  test("returns a proxy avatar URL for a contact whose newest capable inbox is pending", async () => {
    const conversation = {
      id: "conv-1",
      contactId: "contact-1",
      lastActivityAt: new Date("2026-01-01T00:00:00Z"),
      contactInboxes: [
        {
          id: "ci-old",
          channel: "messenger",
          lastMessageAt: new Date("2026-01-01T00:00:00Z"),
          inbox: { name: "Page", status: "connected" },
        },
        {
          id: "ci-new",
          channel: "instagram",
          lastMessageAt: new Date("2026-02-01T00:00:00Z"),
          inbox: { name: "Page", status: "connected" },
        },
      ],
      contact: { id: "contact-1", avatar: null },
      assignedUser: null,
      assignedInboxTeam: null,
      conversationParticipants: [],
    }
    mocks.listInboxPage.mockResolvedValue({
      rows: [conversation],
      nextCursor: null,
    })

    const result = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(result.data[0]?.contact?.avatar).toBe(
      "https://app.example.com/media/avatar/ci-new",
    )
    expect(mocks.resolveContactAvatarUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        contact: conversation.contact,
        contactInboxes: conversation.contactInboxes,
      }),
      expect.any(Function),
    )
  })

  test("list and find never hand the stored full-name text to the client", async () => {
    const conversation = {
      id: "conv-1",
      workspaceId: "ws-1",
      contactId: "contact-1",
      lastActivityAt: new Date("2026-01-01T00:00:00Z"),
      contactInboxes: [],
      contact: {
        id: "contact-1",
        avatar: null,
        email: null,
        phoneNumber: null,
        fullName: "Nagy Laszlo Bence",
        displayName: "Nagy Laszlo Bence",
      },
      assignedUser: null,
      assignedInboxTeam: null,
      conversationParticipants: [],
    }
    mocks.listInboxPage.mockResolvedValue({
      rows: [conversation],
      nextCursor: null,
    })
    mocks.findWithFullRelations.mockResolvedValue(conversation)

    const listed = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )
    const found = await findConversation(
      { id: "conv-1", workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    for (const contact of [listed.data[0]?.contact, found.data.contact]) {
      expect(contact).toMatchObject({
        fullName: "Nagy Laszlo Bence",
        hasStoredFullName: true,
      })
      expect(contact).not.toHaveProperty("displayName")
    }
  })

  test("flags a contact without a stored full name, whose names come from first and last name", async () => {
    mocks.listInboxPage.mockResolvedValue({
      rows: [
        {
          id: "conv-1",
          workspaceId: "ws-1",
          contactId: "contact-1",
          lastActivityAt: new Date("2026-01-01T00:00:00Z"),
          contactInboxes: [],
          contact: {
            id: "contact-1",
            avatar: null,
            email: null,
            phoneNumber: null,
            fullName: "Bence Nagy",
            displayName: null,
          },
          assignedUser: null,
          assignedInboxTeam: null,
          conversationParticipants: [],
        },
      ],
      nextCursor: null,
    })

    const listed = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(listed.data[0]?.contact).toMatchObject({
      fullName: "Bence Nagy",
      hasStoredFullName: false,
    })
    expect(listed.data[0]?.contact).not.toHaveProperty("displayName")
  })

  test("keeps a mirrored contact avatar's raw storage key unchanged", async () => {
    const conversation = {
      id: "conv-1",
      contactId: "contact-1",
      lastActivityAt: new Date("2026-01-01T00:00:00Z"),
      contactInboxes: [
        {
          id: "ci-1",
          channel: "messenger",
          lastMessageAt: new Date("2026-01-01T00:00:00Z"),
          inbox: { name: "Page", status: "connected" },
        },
      ],
      contact: { id: "contact-1", avatar: "avatars/contact-1.png" },
      assignedUser: null,
      assignedInboxTeam: null,
      conversationParticipants: [],
    }
    mocks.listInboxPage.mockResolvedValue({
      rows: [conversation],
      nextCursor: null,
    })

    const result = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(result.data[0]?.contact?.avatar).toBe("avatars/contact-1.png")
  })

  test("each contact inbox carries its inbox's connection status", async () => {
    const contactInbox = (id: string, status: string) => ({
      id,
      channel: "messenger",
      lastMessageAt: new Date("2026-01-01T00:00:00Z"),
      inbox: { name: "Page", status },
    })
    mocks.listInboxPage.mockResolvedValue({
      rows: [
        {
          id: "conv-1",
          contactId: "contact-1",
          lastActivityAt: new Date("2026-01-01T00:00:00Z"),
          contactInboxes: [
            contactInbox("ci-1", "connected"),
            contactInbox("ci-2", "disconnected"),
            contactInbox("ci-3", "legacy"),
          ],
          contact: { id: "contact-1", avatar: "avatars/contact-1.png" },
          assignedUser: null,
          assignedInboxTeam: null,
          conversationParticipants: [],
        },
      ],
      nextCursor: null,
    })

    const result = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(result.data[0]?.contactInboxes.map(({ inbox }) => inbox)).toEqual([
      { name: "Page", status: "connected" },
      { name: "Page", status: "disconnected" },
      { name: "Page", status: null },
    ])
  })

  test("returns null for a WhatsApp contact without an avatar or contact inbox", async () => {
    const conversation = {
      id: "conv-1",
      contactId: "contact-1",
      lastActivityAt: new Date("2026-01-01T00:00:00Z"),
      contactInboxes: [],
      contact: { id: "contact-1", avatar: null },
      assignedUser: null,
      assignedInboxTeam: null,
      conversationParticipants: [],
    }
    mocks.listInboxPage.mockResolvedValue({
      rows: [conversation],
      nextCursor: null,
    })
    mocks.resolveContactAvatarUrl.mockResolvedValueOnce(null)

    const result = await listConversations(
      { workspaceId: "ws-1", channel: "whatsapp" },
      { includeEmailAndPhone: true },
    )

    expect(result.data[0]?.contact?.avatar).toBeNull()
  })

  test("publicUrls returns a stored avatar key as an absolute URL", async () => {
    mocks.listInboxPage.mockResolvedValue({
      rows: [
        {
          id: "conv-1",
          contactId: "contact-1",
          lastActivityAt: new Date("2026-01-01T00:00:00Z"),
          contactInboxes: [],
          contact: { id: "contact-1", avatar: "avatars/contact-1.png" },
          assignedUser: null,
          assignedInboxTeam: null,
          conversationParticipants: [],
        },
      ],
      nextCursor: null,
    })

    const result = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true, publicUrls: true },
    )

    expect(result.data[0]?.contact?.avatar).toBe(
      "https://cdn.example.com/avatars/contact-1.png",
    )
  })

  const conversationRow = (
    id: string,
    contact: { id: string; avatar: string | null },
  ) => ({
    id,
    contactId: contact.id,
    lastActivityAt: new Date("2026-01-01T00:00:00Z"),
    contactInboxes: [],
    contact,
    assignedUser: null,
    assignedInboxTeam: null,
    conversationParticipants: [],
  })

  test("publicUrls reads tenant settings once for the whole page, not per row", async () => {
    mocks.listInboxPage.mockResolvedValue({
      rows: [
        conversationRow("conv-1", { id: "contact-1", avatar: "a/1.png" }),
        conversationRow("conv-2", { id: "contact-2", avatar: "a/2.png" }),
        conversationRow("conv-3", { id: "contact-3", avatar: "a/3.png" }),
      ],
      nextCursor: null,
    })

    await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true, publicUrls: true },
    )

    expect(mocks.resolveTenantSettings).toHaveBeenCalledTimes(1)
  })

  test("without publicUrls tenant settings are never read", async () => {
    mocks.listInboxPage.mockResolvedValue({
      rows: [conversationRow("conv-1", { id: "contact-1", avatar: "a/1.png" })],
      nextCursor: null,
    })

    await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(mocks.resolveTenantSettings).not.toHaveBeenCalled()
  })

  test("publicUrls on an empty page does not read tenant settings", async () => {
    mocks.listInboxPage.mockResolvedValue({ rows: [], nextCursor: null })

    await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true, publicUrls: true },
    )

    expect(mocks.resolveTenantSettings).not.toHaveBeenCalled()
  })

  test("resolves one contact's avatar once when it appears in several conversations", async () => {
    const contact = { id: "contact-1", avatar: "a/1.png" }
    mocks.listInboxPage.mockResolvedValue({
      rows: [
        conversationRow("conv-dm", contact),
        conversationRow("conv-comment-1", contact),
        conversationRow("conv-comment-2", contact),
      ],
      nextCursor: null,
    })

    const result = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true, publicUrls: true },
    )

    expect(mocks.resolveContactAvatarUrl).toHaveBeenCalledTimes(1)
    expect(result.data.map((c) => c.contact?.avatar)).toEqual([
      "https://cdn.example.com/a/1.png",
      "https://cdn.example.com/a/1.png",
      "https://cdn.example.com/a/1.png",
    ])
  })

  test("findConversation with publicUrls returns an absolute avatar URL", async () => {
    mocks.findWithFullRelations.mockResolvedValue({
      id: "conv-1",
      lastActivityAt: new Date("2026-01-01T00:00:00Z"),
      contactInboxes: [],
      contact: { id: "contact-1", avatar: "avatars/contact-1.png" },
      conversationParticipants: [],
    })

    const result = await findConversation(
      { id: "conv-1", workspaceId: "ws-1" },
      { publicUrls: true, includeEmailAndPhone: true },
    )

    expect(result.data.contact?.avatar).toBe(
      "https://cdn.example.com/avatars/contact-1.png",
    )
  })
})

describe("listConversations paging through the inbox list service", () => {
  const encode = (cursor: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(cursor)).toString("base64")
  const row = (id: string, lastActivityAt: Date | null) => ({
    id,
    contactId: "contact-1",
    lastActivityAt,
    contactRepliedAt: null,
    contactInboxes: [],
    contact: null,
    assignedUser: null,
    assignedInboxTeam: null,
    conversationParticipants: [],
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createMessageRepository.mockResolvedValue(mocks.repo)
    mocks.repo.findLastByConversation.mockResolvedValue([])
    mocks.repo.findLastByConversations.mockResolvedValue(new Map())
    mocks.listInboxPage.mockResolvedValue({ rows: [], nextCursor: null })
  })

  test("hands the filters, the caller's access and the page size to the service", async () => {
    const scopeWhere = { assignedUserId: "u-1" }

    await listConversations(
      {
        workspaceId: "ws-1",
        perPage: 5,
        tags: ["noAdminReply"],
        keyword: "ada",
      },
      { includeEmailAndPhone: false, scopeWhere },
    )

    expect(mocks.listInboxPage).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        limit: 5,
        cursor: null,
        filters: expect.objectContaining({
          tags: ["noAdminReply"],
          keyword: "ada",
        }),
        access: { includeEmailAndPhone: false, scopeWhere },
      }),
    )
  })

  test("decodes a cursor written before this change, with a time and an id", async () => {
    const lastActivityAt = "2026-11-08T04:19:40.433Z"

    await listConversations(
      { workspaceId: "ws-1", cursor: encode({ lastActivityAt, id: "100" }) },
      { includeEmailAndPhone: true },
    )

    expect(mocks.listInboxPage).toHaveBeenCalledWith(
      expect.objectContaining({
        cursor: {
          order: "recentActivity",
          sortAt: new Date(lastActivityAt),
          id: "100",
        },
      }),
    )
  })

  test("decodes a cursor of a conversation that never had activity", async () => {
    await listConversations(
      {
        workspaceId: "ws-1",
        cursor: encode({ lastActivityAt: null, id: "7" }),
      },
      { includeEmailAndPhone: true },
    )

    expect(mocks.listInboxPage).toHaveBeenCalledWith(
      expect.objectContaining({
        cursor: { order: "recentActivity", sortAt: null, id: "7" },
      }),
    )
  })

  test.each([
    ["malformed", { cursor: "%%%" }],
    [
      "issued for another order",
      {
        cursor: encode({ lastActivityAt: null, id: "1" }),
        order: "waitingLongest" as const,
        replyState: "unreplied" as const,
      },
    ],
  ])("rejects a cursor that is %s with invalidCursor instead of restarting at page one", async (_label, request) => {
    await expect(
      listConversations(
        { workspaceId: "ws-1", ...request },
        { includeEmailAndPhone: true },
      ),
    ).rejects.toMatchObject({ code: "invalidCursor", status: 400 })
    expect(mocks.listInboxPage).not.toHaveBeenCalled()
  })

  test("an empty cursor starts at the first page", async () => {
    await listConversations(
      { workspaceId: "ws-1", cursor: "" },
      { includeEmailAndPhone: true },
    )

    expect(mocks.listInboxPage).toHaveBeenCalledWith(
      expect.objectContaining({ cursor: null }),
    )
  })

  test("encodes the service's next position as nextCursor, in the same format", async () => {
    const lastActivityAt = new Date("2026-11-08T04:19:40.433Z")
    mocks.listInboxPage.mockResolvedValue({
      rows: [row("20", lastActivityAt)],
      nextCursor: { order: "recentActivity", sortAt: lastActivityAt, id: "20" },
    })

    const result = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(result.nextCursor).toBe(encode({ lastActivityAt, id: "20" }))
    expect(result.prevCursor).toBeNull()
  })

  test("has no nextCursor on the last page and a prevCursor after the first", async () => {
    mocks.listInboxPage.mockResolvedValue({
      rows: [row("20", new Date("2026-11-08T04:19:40.433Z"))],
      nextCursor: null,
      firstCursor: {
        order: "recentActivity",
        sortAt: new Date("2026-11-08T04:19:40.433Z"),
        id: "20",
      },
    })

    const result = await listConversations(
      {
        workspaceId: "ws-1",
        cursor: encode({ lastActivityAt: null, id: "30" }),
      },
      { includeEmailAndPhone: true },
    )

    expect(result.nextCursor).toBeNull()
    expect(result.prevCursor).toBe(
      encode({ lastActivityAt: "2026-11-08T04:19:40.433Z", id: "20" }),
    )
  })
})

describe("listConversations review threads", () => {
  const reviewRow = {
    id: "11640681410281472",
    inboxId: "inbox-1",
    inboxConnected: true,
    provider: "facebook",
    recommendation: "negative",
    rating: null,
    text: "Slow",
    reviewerName: "Ann",
    reviewerExternalId: "psid-ann",
    providerReviewKey: "page_review",
    providerCreatedAt: new Date("2026-12-01T00:00:00Z"),
    createdAt: new Date("2026-12-02T00:00:00Z"),
    deletedAt: null,
  }
  const thread = (id: string, sourceId: string | null, psid: string) => ({
    id,
    sourceId,
    contactId: `contact-${id}`,
    lastActivityAt: new Date("2026-12-03T00:00:00Z"),
    contactInboxes: [
      {
        id: `ci-${id}`,
        inboxId: "inbox-1",
        sourceId: psid,
        inbox: { name: "Page", status: "connected" },
      },
    ],
    contact: null,
    assignedUser: null,
    assignedInboxTeam: null,
    conversationParticipants: [],
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.createMessageRepository.mockResolvedValue(mocks.repo)
    mocks.repo.findLastByConversation.mockResolvedValue([])
    mocks.repo.findLastByConversations.mockResolvedValue(new Map())
    mocks.findWithInboxByIds.mockResolvedValue([reviewRow])
  })

  test("a page reads its reviews once and labels every row's kind", async () => {
    mocks.listInboxPage.mockResolvedValue({
      rows: [
        thread("1", `review:${reviewRow.id}`, "psid-ann"),
        thread("2", `review:${reviewRow.id}`, "psid-other"),
        thread("3", "123_456", "psid-x"),
        thread("4", null, "psid-y"),
      ],
      nextCursor: null,
    })

    const result = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(mocks.findWithInboxByIds).toHaveBeenCalledTimes(1)
    expect(mocks.findWithInboxByIds).toHaveBeenCalledWith({
      ids: [reviewRow.id],
      workspaceId: "ws-1",
    })
    expect(result.data.map((row) => row.kind)).toEqual([
      "review",
      "review",
      "comment",
      "direct",
    ])
    expect(result.data[0]?.review).toMatchObject({
      id: reviewRow.id,
      isReviewerThread: true,
      detailsReceived: true,
      providerReviewKey: "page_review",
      inboxConnected: true,
    })
    expect(result.data[1]?.review?.isReviewerThread).toBe(false)
    expect(result.data[2]?.review).toBeNull()
    expect(result.data[3]?.review).toBeNull()
  })

  test("the compact view carries the short review summary", async () => {
    mocks.listInboxPage.mockResolvedValue({
      rows: [thread("1", `review:${reviewRow.id}`, "psid-ann")],
      nextCursor: null,
    })

    const result = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true, view: "compact" },
    )

    expect(result.data[0]?.review).toEqual({
      id: reviewRow.id,
      recommendation: "negative",
      deleted: false,
    })
  })

  test("a page without a review thread makes the lookup with no ids", async () => {
    mocks.findWithInboxByIds.mockResolvedValue([])
    mocks.listInboxPage.mockResolvedValue({
      rows: [thread("3", "123_456", "psid-x"), thread("4", null, "psid-y")],
      nextCursor: null,
    })

    await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(mocks.findWithInboxByIds).toHaveBeenCalledWith({
      ids: [],
      workspaceId: "ws-1",
    })
  })

  test("a review row that is gone leaves the thread kind review with no summary", async () => {
    mocks.findWithInboxByIds.mockResolvedValue([])
    mocks.listInboxPage.mockResolvedValue({
      rows: [thread("1", "review:999", "psid-ann")],
      nextCursor: null,
    })

    const result = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(result.data[0]).toMatchObject({ kind: "review", review: null })
  })

  test("findConversation returns the full review", async () => {
    mocks.findWithFullRelations.mockResolvedValue(
      thread("1", `review:${reviewRow.id}`, "psid-ann"),
    )

    const result = await findConversation(
      { id: "1", workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    expect(result.data).toMatchObject({
      kind: "review",
      review: { id: reviewRow.id, isReviewerThread: true },
    })
  })
})
