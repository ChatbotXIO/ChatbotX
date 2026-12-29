// @vitest-environment node

import type { WorkspaceMemberPermissions } from "@chatbotx.io/database/partials"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  /** Hidden networks the workspace still has a connection of. */
  connected: new Set<string>(),
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`)
  }),
  notFound: vi.fn(() => {
    throw new Error("notFound")
  }),
  requireWorkspaceMembership: vi.fn(),
  hiddenFeatures: vi.fn(async () => new Set<string>()),
}))

vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
  notFound: mocks.notFound,
}))
vi.mock("@/lib/workspace/resolve-hidden-features", () => ({
  resolveHiddenFeatures: mocks.hiddenFeatures,
}))
vi.mock("@/lib/workspace/resolve-ads-networks-with-connection", () => ({
  resolveAdsNetworksWithConnection: () => Promise.resolve(mocks.connected),
}))
vi.mock("@/lib/auth/require-workspace-permission", () => ({
  requireWorkspaceMembership: mocks.requireWorkspaceMembership,
}))

const { default: AdsIndexPage } = await import(
  "../src/app/space/[workspaceId]/ads/page"
)
const { requireAdsPage } = await import(
  "../src/features/ads/lib/require-ads-page"
)

const asMember = (permissions: Partial<WorkspaceMemberPermissions>) =>
  mocks.requireWorkspaceMembership.mockResolvedValue({
    targetWorkspace: { createdAt: new Date(2026, 10, 20), timezone: "UTC" },
    targetWorkspaceMember: { userId: "7", permissions },
  })

const open = () =>
  AdsIndexPage({ params: Promise.resolve({ workspaceId: "1" }) })

describe("/ads", () => {
  beforeEach(() => {
    mocks.redirect.mockClear()
    mocks.notFound.mockClear()
    mocks.hiddenFeatures.mockReset().mockResolvedValue(new Set())
  })

  test("opens the first visible page", async () => {
    asMember({ superAdmin: true })

    await expect(open()).rejects.toThrow("redirect:/space/1/ads/overview")
  })

  test("skips to the first page the member can see, never back to /ads", async () => {
    asMember({})

    await expect(open()).rejects.toThrow("redirect:/space/1/ads/leads")
  })

  test("redirects to the first page the tenant's policy leaves visible", async () => {
    asMember({ superAdmin: true })
    mocks.hiddenFeatures.mockResolvedValueOnce(new Set(["ads.meta"]))

    // Overview shows our own numbers for every network: it stays the first page without Meta.
    await expect(open()).rejects.toThrow("redirect:/space/1/ads/overview")
  })

  test("is a 404 when the tenant hides ads", async () => {
    asMember({ superAdmin: true })
    mocks.hiddenFeatures.mockResolvedValueOnce(new Set(["ads"]))

    await expect(open()).rejects.toThrow("notFound")
  })

  test("is a 404 when nothing is visible", async () => {
    asMember({})
    mocks.hiddenFeatures.mockResolvedValueOnce(new Set(["ads.meta"]))

    await expect(open()).rejects.toThrow("notFound")
    expect(mocks.redirect).not.toHaveBeenCalled()
  })
})

describe("requireAdsPage", () => {
  test("404s a page the member may not see even though the section is open", async () => {
    asMember({})

    await expect(requireAdsPage("1", "overview")).rejects.toThrow("notFound")
    await expect(requireAdsPage("1", "leads")).resolves.toEqual({
      canManage: false,
      canUseLeadData: false,
      userId: "7",
      canExport: false,
      canBroadcast: false,
      isSuperAdmin: false,
      isMetaHidden: false,
      workspaceCreatedAt: new Date(2026, 10, 20),
      workspaceTimezone: "UTC",
    })
  })

  test("an analytics member reads the report pages but never manages", async () => {
    asMember({ analytics: true })

    await expect(requireAdsPage("1", "overview")).resolves.toMatchObject({
      canManage: false,
    })
    await expect(requireAdsPage("1", "click-to-message")).rejects.toThrow(
      "notFound",
    )
  })

  test("a member with ads manages and exports", async () => {
    asMember({ ads: true })
    await expect(
      requireAdsPage("1", "click-to-message"),
    ).resolves.toMatchObject({ canManage: true, canExport: true })
  })

  test("lead data needs ads and email and phone, and no limit to assigned contacts", async () => {
    asMember({ ads: true, emailAndPhone: true })
    await expect(requireAdsPage("1", "leads")).resolves.toMatchObject({
      canUseLeadData: true,
    })
    asMember({ ads: true })
    await expect(requireAdsPage("1", "leads")).resolves.toMatchObject({
      canUseLeadData: false,
    })
  })

  test("a member limited to their assigned contacts manages but never exports", async () => {
    asMember({ ads: true, onlyAssignedContacts: true })
    await expect(requireAdsPage("1", "ad-performance")).resolves.toMatchObject({
      canManage: true,
      canExport: false,
    })
  })

  test("reports super admins as able to manage", async () => {
    asMember({ superAdmin: true })

    await expect(requireAdsPage("1", "ad-performance")).resolves.toEqual({
      canManage: true,
      canUseLeadData: true,
      userId: "7",
      canExport: true,
      canBroadcast: true,
      isSuperAdmin: true,
      isMetaHidden: false,
      workspaceCreatedAt: new Date(2026, 10, 20),
      workspaceTimezone: "UTC",
    })
  })

  test("404s a page hidden by the tenant's white-label policy", async () => {
    asMember({ superAdmin: true })
    mocks.hiddenFeatures.mockResolvedValue(new Set(["ads.meta"]))

    await expect(requireAdsPage("1", "creatives")).rejects.toThrow("notFound")
    // Campaigns is a tab: it stays while another network is visible.
    await expect(requireAdsPage("1", "campaigns")).resolves.toMatchObject({
      canManage: true,
    })
    await expect(requireAdsPage("1", "overview")).resolves.toMatchObject({
      isMetaHidden: true,
    })
    await expect(requireAdsPage("1", "conversions")).resolves.toMatchObject({
      canManage: true,
    })
  })

  test("the Campaigns tab is a 404 for a member who cannot read Ads and when every network is hidden", async () => {
    asMember({ contacts: true })
    await expect(requireAdsPage("1", "campaigns")).rejects.toThrow("notFound")

    asMember({ analytics: true })
    await expect(requireAdsPage("1", "campaigns")).resolves.toMatchObject({
      canManage: false,
    })

    mocks.hiddenFeatures.mockResolvedValue(
      new Set(["ads.meta", "ads.google", "ads.tiktok"]),
    )
    await expect(requireAdsPage("1", "campaigns")).rejects.toThrow("notFound")
  })

  test("with all of Ads hidden, a workspace that still has a Meta connection keeps Connections and Click-to-Message", async () => {
    asMember({ superAdmin: true })
    mocks.hiddenFeatures.mockResolvedValue(new Set(["ads"]))
    mocks.connected = new Set(["meta"])
    try {
      await expect(requireAdsPage("1", "connections")).resolves.toMatchObject({
        canManage: true,
      })
      await expect(requireAdsPage("1", "overview")).rejects.toThrow("notFound")
    } finally {
      mocks.connected = new Set()
    }
  })
})
