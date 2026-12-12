// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listInboxPage: vi.fn(),
  findWithFullRelations: vi.fn(),
  repo: {
    findLastByConversation: vi.fn().mockResolvedValue([]),
    findLastByConversations: vi.fn().mockResolvedValue(new Map()),
  },
}))

vi.mock("@chatbotx.io/business", () => ({
  reviewService: { findWithInboxByIds: vi.fn(async () => []) },
  listInboxPage: mocks.listInboxPage,
  conversationService: {
    findWithFullRelations: mocks.findWithFullRelations,
  },
  resolveContactAvatarUrl: vi.fn(async () => null),
  resolveTenantSettings: vi.fn(async () => ({ storageUrl: "https://cdn" })),
  tagService: { listTagPreviewsByContactIds: vi.fn(async () => new Map()) },
}))
vi.mock("@chatbotx.io/business/utils", () => ({
  toPublicStorageUrl: (key: string, base: string) => `${base}/${key}`,
}))
vi.mock("@chatbotx.io/business/errors", () => ({
  notFoundException: (message: string) => new Error(message),
}))
vi.mock("@chatbotx.io/database/repositories", () => ({
  contactInboxOperationalColumns: { sourceIdentityHistory: false },
  recentParticipantsRelation: { limit: 3 },
  createMessageRepository: vi.fn(async () => mocks.repo),
  getSafeSinceTime: vi.fn((value: Date | undefined) => value),
}))
vi.mock("@/lib/auth/utils", () => ({
  assertCurrentUserCanAccessChatbot: vi.fn().mockResolvedValue(undefined),
}))
const { listConversations, findConversation } = await import(
  "../src/features/conversations/queries/list-conversations.query"
)
const {
  conversationContactInboxResource,
  conversationCompactContactInboxResource,
} = await import("../src/features/conversations/schema/resource")

const buildContactInbox = (profile: {
  followsBusiness: boolean | null
  followerCount: number | null
}) => ({
  id: "ci-1",
  contactId: "contact-1",
  inboxId: "inbox-1",
  channel: "instagram",
  source: "inboundMessage",
  sourceId: "igsid",
  sourceUserId: null,
  sourceUsername: "someone",
  language: null,
  lastMessageAt: null,
  lastIncomingMessageAt: null,
  contactLastReadAt: null,
  referral: null,
  threadControlState: null,
  threadOwnerRole: null,
  threadControlUpdatedAt: null,
  threadOwnerExpiresAt: null,
  threadOwnerAppId: null,
  threadControlLastEvent: null,
  inbox: { id: "inbox-1", name: "IG", channel: "instagram" },
  ...profile,
})

const buildConversation = (
  contactInbox: ReturnType<typeof buildContactInbox>,
) => ({
  id: "conv-1",
  workspaceId: "ws-1",
  contactId: "contact-1",
  lastActivityAt: new Date("2026-01-01T00:00:00Z"),
  contactInboxes: [contactInbox],
  contact: null,
  assignedUser: null,
  assignedInboxTeam: null,
  conversationParticipants: [],
})

describe("conversation contact inbox profile facts", () => {
  beforeEach(() => {
    mocks.repo.findLastByConversation.mockResolvedValue([])
    mocks.repo.findLastByConversations.mockResolvedValue(new Map())
  })

  test.each([
    { followsBusiness: true, followerCount: 1500 },
    { followsBusiness: false, followerCount: 0 },
    { followsBusiness: null, followerCount: null },
  ])("full list and findConversation carry %o", async (profile) => {
    const conversation = buildConversation(buildContactInbox(profile))
    mocks.listInboxPage.mockResolvedValue({
      rows: [conversation],
      nextCursor: null,
    })
    mocks.findWithFullRelations.mockResolvedValue(conversation)

    const list = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )
    const found = await findConversation(
      { id: "conv-1", workspaceId: "ws-1" },
      { includeEmailAndPhone: true },
    )

    for (const contactInbox of [
      list.data[0]?.contactInboxes[0],
      found.data.contactInboxes[0],
    ]) {
      expect(contactInbox).toMatchObject(profile)
      expect(
        conversationContactInboxResource.safeParse(contactInbox).success,
      ).toBe(true)
    }
  })

  test("the compact list carries the facts and validates", async () => {
    const profile = { followsBusiness: false, followerCount: 0 }
    mocks.listInboxPage.mockResolvedValue({
      rows: [buildConversation(buildContactInbox(profile))],
      nextCursor: null,
    })

    const list = await listConversations(
      { workspaceId: "ws-1" },
      { includeEmailAndPhone: true, view: "compact" },
    )

    const contactInbox = list.data[0]?.contactInboxes[0]
    expect(contactInbox).toMatchObject(profile)
    expect(
      conversationCompactContactInboxResource.safeParse(contactInbox).success,
    ).toBe(true)
  })

  describe("the channel id of an identity that is a phone number or an email", () => {
    const inboxOf = (channel: string, sourceId: string) => ({
      ...buildContactInbox({ followsBusiness: null, followerCount: null }),
      channel,
      sourceId,
    })
    const idsOf = async (
      includeEmailAndPhone: boolean,
      view: "full" | "compact",
    ) => {
      mocks.listInboxPage.mockResolvedValue({
        rows: [
          {
            ...buildConversation(inboxOf("whatsapp", "84900000001")),
            contactInboxes: [
              inboxOf("whatsapp", "84900000001"),
              inboxOf("smtp", "ada@example.test"),
              inboxOf("messenger", "psid-1"),
            ],
          },
        ],
        nextCursor: null,
      })
      const request = { workspaceId: "ws-1" }
      // Each branch narrows `view`, so the matching overload is picked.
      const list =
        view === "compact"
          ? await listConversations(request, { includeEmailAndPhone, view })
          : await listConversations(request, { includeEmailAndPhone, view })
      return list.data[0]?.contactInboxes.map((ci) => ci.sourceId)
    }

    test.each([
      "full",
      "compact",
    ] as const)("is hidden from a member without email and phone access (%s list), others stay", async (view) => {
      expect(await idsOf(false, view)).toEqual(["", "", "psid-1"])
    })

    test("is returned to a member with the permission", async () => {
      expect(await idsOf(true, "full")).toEqual([
        "84900000001",
        "ada@example.test",
        "psid-1",
      ])
    })

    test("is hidden from findConversation too", async () => {
      mocks.findWithFullRelations.mockResolvedValue(
        buildConversation(inboxOf("whatsapp", "84900000001")),
      )

      const found = await findConversation(
        { id: "conv-1", workspaceId: "ws-1" },
        { includeEmailAndPhone: false },
      )

      expect(found.data.contactInboxes[0]?.sourceId).toBe("")
    })
  })

  describe("the contact's email and phone", () => {
    const withContact = () => ({
      ...buildConversation(
        buildContactInbox({ followsBusiness: null, followerCount: null }),
      ),
      contact: {
        id: "contact-1",
        avatar: null,
        email: "ada@example.test",
        phoneNumber: "+84900000001",
        firstName: "Ada",
      },
    })

    test.each([
      [true, "ada@example.test", "+84900000001"],
      [false, null, null],
    ])("list with includeEmailAndPhone=%s returns %s / %s", async (includeEmailAndPhone, email, phoneNumber) => {
      mocks.listInboxPage.mockResolvedValue({
        rows: [withContact()],
        nextCursor: null,
      })

      const list = await listConversations(
        { workspaceId: "ws-1" },
        { includeEmailAndPhone },
      )

      expect(list.data[0]?.contact).toMatchObject({
        firstName: "Ada",
        email,
        phoneNumber,
      })
    })

    test.each([
      [true, "ada@example.test", "+84900000001"],
      [false, null, null],
    ])("findConversation with includeEmailAndPhone=%s returns %s / %s", async (includeEmailAndPhone, email, phoneNumber) => {
      mocks.findWithFullRelations.mockResolvedValue(withContact())

      const found = await findConversation(
        { id: "conv-1", workspaceId: "ws-1" },
        { includeEmailAndPhone },
      )

      expect(found.data.contact).toMatchObject({
        firstName: "Ada",
        email,
        phoneNumber,
      })
    })
  })
})
