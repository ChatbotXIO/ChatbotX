// @vitest-environment node

import type { WorkspaceMemberPermissions } from "@chatbotx.io/database/partials"
import type { ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

// The page is guarded by membership plus `ads` only (never by the Ads menu or
// the tenant's hidden features, which only drop the statistics link); the real
// permission predicate decides, the Google Ads settings component and its
// loader are faked so only the guard, the statistics link and the redirect of
// the old Settings route are read.
const mocks = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error("notFound")
  }),
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`)
  }),
  permissions: {} as Record<string, boolean>,
  hiddenFeatures: vi.fn(async () => new Set<string>()),
  load: vi.fn(async () => ({
    setup: null,
    isConfigured: true,
    session: null,
    consent: null,
  })),
}))

vi.mock("@/lib/auth/utils", () => ({
  getCurrentUserAndTargetWorkspace: async () => ({ isSupportSession: false }),
}))

vi.mock("next/navigation", () => ({
  notFound: mocks.notFound,
  redirect: mocks.redirect,
}))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("@/lib/workspace/resolve-hidden-features", () => ({
  resolveHiddenFeatures: mocks.hiddenFeatures,
}))
vi.mock("@/lib/auth/require-workspace-permission", async () => {
  const { hasWorkspacePermission } = await import(
    "@chatbotx.io/business/workspace-member/permissions"
  )
  return {
    requireWorkspacePermission: (_id: string, key: "ads") => {
      if (!hasWorkspacePermission(mocks.permissions, key)) {
        mocks.notFound()
      }
    },
  }
})
vi.mock("@/features/ads/components/ads-page-header", () => ({
  AdsPageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}))
vi.mock(
  "@/features/integration-google-ads/components/google-ads-settings",
  () => ({
    GoogleAdsSettings: ({
      showStatisticsLink,
    }: {
      showStatisticsLink: boolean
    }) => <span data-google-settings data-statistics={showStatisticsLink} />,
  }),
)
vi.mock("@/features/integration-google-ads/lib/load-settings-page", () => ({
  loadGoogleAdsSettingsPage: mocks.load,
}))

const { default: AdsGoogleAdsPage } = await import(
  "../src/app/space/[workspaceId]/ads/connections/google-ads/page"
)
const { default: LegacySettingsPage } = await import(
  "../src/app/space/[workspaceId]/(settings)/settings/integrations/google-ads/page"
)

const asMember = (permissions: Partial<WorkspaceMemberPermissions>) => {
  mocks.permissions = permissions as Record<string, boolean>
}

const open = async () =>
  renderToStaticMarkup(
    (await AdsGoogleAdsPage({
      params: Promise.resolve({ workspaceId: "1" }),
      searchParams: Promise.resolve({}),
    })) as ReactElement,
  )

beforeEach(() => {
  vi.clearAllMocks()
})

describe("Ads → Connections → Google Ads page", () => {
  test.each([
    ["ads", { ads: true }],
    ["super admin", { superAdmin: true }],
  ])("a member with %s manages Google Ads here", async (_label, permissions) => {
    asMember(permissions)

    expect(await open()).toContain("data-google-settings")
  })

  test.each([
    ["ads", false],
    ["ads.google", false],
    ["ads.meta", true],
  ])("hiding %s for the tenant does not lock the connection (statistics link: %s)", async (hidden, shown) => {
    mocks.hiddenFeatures.mockResolvedValueOnce(new Set([hidden]))
    asMember({ ads: true })

    const html = await open()
    expect(html).toContain("data-google-settings")
    expect(html).toContain(`data-statistics="${shown}"`)
  })

  test("a view-only member (analytics without ads) gets a 404 before any load", async () => {
    asMember({ analytics: true })

    await expect(open()).rejects.toThrow("notFound")
    expect(mocks.load).not.toHaveBeenCalled()
  })
})

describe("the old Settings route", () => {
  test("redirects to the Ads page and keeps the query string of an in-flight OAuth return", async () => {
    await expect(
      LegacySettingsPage({
        params: Promise.resolve({ workspaceId: "1" }),
        searchParams: Promise.resolve({ session: "9", connect_error: "x" }),
      }),
    ).rejects.toThrow(
      "redirect:/space/1/ads/connections/google-ads?session=9&connect_error=x",
    )
  })
})
