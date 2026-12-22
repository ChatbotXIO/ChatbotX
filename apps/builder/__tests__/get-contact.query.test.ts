// @vitest-environment node

import { beforeEach, describe, expect, test, vi } from "vitest"
import { getContact } from "@/features/contacts/queries/get-contact.query"
import { getContactResponse } from "@/features/contacts/schema/query"

const {
  mockFindDetailOrFail,
  mockMaskContactEmailAndPhone,
  mockResolveProfiles,
} = vi.hoisted(() => ({
  mockFindDetailOrFail: vi.fn(),
  mockMaskContactEmailAndPhone: vi.fn(),
  mockResolveProfiles: vi.fn(async (): Promise<unknown[]> => []),
}))

// The stored-only reader stays the real shared helper; only the live one is stubbed.
vi.mock(
  "@chatbotx.io/variables/contact-profile-snapshot",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@chatbotx.io/variables/contact-profile-snapshot")
    >()),
    resolveContactInboxProfileSnapshots: mockResolveProfiles,
  }),
)

vi.mock("@chatbotx.io/business", () => ({
  contactService: { findDetailOrFail: mockFindDetailOrFail },
}))

vi.mock("@/features/contacts/permissions", () => ({
  maskContactEmailAndPhone: mockMaskContactEmailAndPhone,
}))

const { mockResolveAvatars } = vi.hoisted(() => ({
  mockResolveAvatars: vi.fn(async (contacts: unknown[]) => contacts),
}))
vi.mock("@/features/contacts/queries/resolve-contact-avatars", () => ({
  resolveContactAvatars: mockResolveAvatars,
}))

describe("getContact", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("applies assigned-contact scope and masks PII for restricted members", async () => {
    const contact = {
      id: "contact-1",
      email: "ada@example.com",
      phoneNumber: "+12025550123",
      conversation: null,
      contactCustomFields: [],
      contactInboxes: [],
    }
    const maskedContact = {
      id: "contact-1",
      email: null,
      phoneNumber: null,
    }
    const scope = {
      canViewEmailAndPhone: false,
      restrictToAssignedUserId: "user-1",
    }
    mockFindDetailOrFail.mockResolvedValue(contact)
    mockMaskContactEmailAndPhone.mockReturnValue(maskedContact)

    await expect(
      getContact({ contactId: "contact-1", workspaceId: "workspace-1" }, scope),
    ).resolves.toEqual({
      ...maskedContact,
      contactInboxProfiles: [],
      customFields: [],
    })

    expect(mockFindDetailOrFail).toHaveBeenCalledWith({
      accessScope: { restrictToAssignedUserId: "user-1" },
      id: "contact-1",
      workspaceId: "workspace-1",
    })
    expect(mockMaskContactEmailAndPhone).toHaveBeenCalledWith({
      email: "ada@example.com",
      id: "contact-1",
      phoneNumber: "+12025550123",
    })
  })

  test("never hands the stored full-name text to the caller", async () => {
    mockFindDetailOrFail.mockResolvedValue({
      id: "contact-1",
      fullName: "Nagy Laszlo Bence",
      displayName: "Nagy Laszlo Bence",
      conversation: null,
      contactCustomFields: [],
      contactInboxes: [],
    })

    const result = await getContact(
      { contactId: "contact-1", workspaceId: "workspace-1" },
      { canViewEmailAndPhone: true },
    )

    expect(result).toMatchObject({ fullName: "Nagy Laszlo Bence" })
    expect(result).not.toHaveProperty("displayName")
  })

  describe("contact inbox profile facts", () => {
    const scope = { canViewEmailAndPhone: true }
    const input = { contactId: "contact-1", workspaceId: "workspace-1" }
    const instagramInbox = {
      id: "11",
      channel: "instagram",
      sourceId: "igsid-1",
      inboxId: "inbox-1",
      followsBusiness: false,
      businessFollowsContact: null,
      accountVerified: null,
      followerCount: 10,
      sourceUsername: null,
    }
    const detail = (contactInboxes: unknown[]) => ({
      id: "1",
      workspaceId: "1",
      createdAt: new Date(),
      updatedAt: new Date(),
      avatar: null,
      email: null,
      phoneNumber: null,
      emailVerified: false,
      emailOptIn: false,
      smsOptIn: false,
      firstName: null,
      lastName: null,
      fullName: null,
      gender: "unknown",
      lastReadAt: null,
      ref: null,
      country: null,
      state: null,
      city: null,
      location: null,
      locale: null,
      timezone: null,
      subscribedAt: null,
      broadcastSubscribedAt: null,
      blockedAt: null,
      totalTagged: 0,
      totalNewTagged: 0,
      tags: [],
      conversation: null,
      contactCustomFields: [],
      contactInboxes,
    })

    test("returns only the exposed facts of the live profile, never the contact inboxes", async () => {
      mockFindDetailOrFail.mockResolvedValue(detail([instagramInbox]))
      mockResolveProfiles.mockResolvedValue([
        {
          contactInboxId: "11",
          followsBusiness: true,
          businessFollowsContact: true,
          accountVerified: true,
          followerCount: 99,
          username: "handle",
        },
      ])

      const result = await getContact(input, scope)

      expect(result.contactInboxProfiles).toEqual([
        { contactInboxId: "11", followsBusiness: true, followerCount: 99 },
      ])
      expect(result).not.toHaveProperty("contactInboxes")
      expect(mockResolveProfiles).toHaveBeenCalledWith({
        contactInboxes: [instagramInbox],
        workspaceId: "workspace-1",
        timeoutMs: 3000,
      })
    })

    test("loads the contact inbox rows once and shares them between avatars and profiles", async () => {
      const rows = [instagramInbox]
      mockFindDetailOrFail.mockResolvedValue(detail(rows))
      mockResolveProfiles.mockResolvedValue([])

      await getContact(input, scope)

      expect(mockFindDetailOrFail).toHaveBeenCalledTimes(1)
      expect(mockResolveAvatars).toHaveBeenCalledWith(
        [expect.objectContaining({ id: "1" })],
        "workspace-1",
        { contactInboxes: rows },
      )
      expect(mockResolveProfiles).toHaveBeenCalledWith(
        expect.objectContaining({ contactInboxes: rows }),
      )
    })

    test("liveProfiles: false reads the stored values and never calls the channel", async () => {
      mockFindDetailOrFail.mockResolvedValue(detail([instagramInbox]))

      const result = await getContact(input, scope, { liveProfiles: false })

      expect(result.contactInboxProfiles).toEqual([
        { contactInboxId: "11", followsBusiness: false, followerCount: 10 },
      ])
      expect(mockResolveProfiles).not.toHaveBeenCalled()
    })

    test("does not read profiles when the contact cannot be loaded", async () => {
      mockFindDetailOrFail.mockRejectedValue(new Error("Contact not found"))

      await expect(getContact(input, scope)).rejects.toThrow(
        "Contact not found",
      )

      expect(mockResolveProfiles).not.toHaveBeenCalled()
    })

    test("the result satisfies the response schema", async () => {
      mockFindDetailOrFail.mockResolvedValue(detail([instagramInbox]))
      mockResolveProfiles.mockResolvedValue([])

      const result = await getContact(input, scope)

      expect(() => getContactResponse.parse(result)).not.toThrow()
    })
  })
})
