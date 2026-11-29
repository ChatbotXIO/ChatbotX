// @vitest-environment node

import type { ContactInboxModel } from "@chatbotx.io/database/types"
import { beforeEach, describe, expect, test, vi } from "vitest"

const { mockResolveProfiles } = vi.hoisted(() => ({
  mockResolveProfiles: vi.fn(),
}))

vi.mock("@chatbotx.io/variables/contact-profile-snapshot", () => ({
  resolveContactInboxProfileSnapshots: mockResolveProfiles,
  getStoredContactInboxProfileSnapshots: vi.fn(),
}))

const { withContactInboxProfiles } = await import(
  "@/features/contacts/lib/contact-inbox-profiles"
)

type InboxRow = ContactInboxModel & { inbox: { id: string } }

const row = (id: string, overrides: Partial<ContactInboxModel> = {}) =>
  ({
    id,
    channel: "instagram",
    followsBusiness: false,
    businessFollowsContact: true,
    accountVerified: true,
    followerCount: 1,
    sourceUsername: "stored",
    inbox: { id: `inbox-${id}` },
    ...overrides,
  }) as InboxRow

const profile = (contactInboxId: string, followerCount: number) => ({
  contactInboxId,
  followsBusiness: true,
  businessFollowsContact: false,
  accountVerified: false,
  followerCount,
  username: "live",
})

describe("withContactInboxProfiles", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("overlays only follows-business and follower count on matched rows, keeping order", async () => {
    const first = row("a")
    const second = row("b")
    mockResolveProfiles.mockResolvedValue([profile("b", 50), profile("a", 40)])

    const result = await withContactInboxProfiles(
      [first, second],
      "workspace-1",
    )

    expect(result).toEqual([
      { ...first, followsBusiness: true, followerCount: 40 },
      { ...second, followsBusiness: true, followerCount: 50 },
    ])
    // The undocumented facts stay as stored.
    expect(result[0]).toMatchObject({
      businessFollowsContact: true,
      accountVerified: true,
      sourceUsername: "stored",
    })
    expect(mockResolveProfiles).toHaveBeenCalledWith({
      contactInboxes: [first, second],
      workspaceId: "workspace-1",
      timeoutMs: 3000,
    })
  })

  test("leaves unmatched rows untouched, relations included", async () => {
    const matched = row("a")
    const unmatched = row("b", { channel: "messenger" })
    mockResolveProfiles.mockResolvedValue([profile("a", 9)])

    const result = await withContactInboxProfiles(
      [unmatched, matched],
      "workspace-1",
    )

    expect(result[0]).toBe(unmatched)
    expect(result[0]?.inbox).toEqual({ id: "inbox-b" })
    expect(result[1]).toMatchObject({
      followerCount: 9,
      inbox: { id: "inbox-a" },
    })
  })

  test("returns the rows unchanged when nothing resolves", async () => {
    const rows = [row("a"), row("b")]
    mockResolveProfiles.mockResolvedValue([])

    const result = await withContactInboxProfiles(rows, "workspace-1")

    expect(result).toEqual(rows)
  })
})
