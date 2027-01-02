// @vitest-environment node

import type { WorkspaceMemberPermissions } from "@chatbotx.io/database/partials"
import type { ReactElement, ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, test, vi } from "vitest"

// Server pages moved into the Ads section: the real `requireAdsPage` decides
// who gets in (permissions → menu rule), everything below it is faked so only
// the guard, the queries it protects and the cards shown are read back.
const mocks = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error("notFound")
  }),
  requireWorkspaceMembership: vi.fn(),
  hiddenFeatures: vi.fn(async () => new Set<string>()),
  listAutomations: vi.fn(async () => ({ data: [], pageCount: 0 })),
  getAutomation: vi.fn(async () => ({
    id: "a1",
    name: "Auto 1",
    pageName: "Page",
    formId: "f",
    formName: "Form",
    fieldMapping: [],
  })),
  googleSection: vi.fn(() => <span data-google-section />),
  listAnalyticsFilterOptions: vi.fn(async () => [
    { id: "11", name: "Page A", channel: "messenger" },
    { id: "12", name: "Shop line", channel: "line" },
  ]),
  loadAdsInboxOptions: vi.fn(async () => [
    { id: "11", name: "Page A", channel: "messenger", integrationId: "901" },
  ]),
}))

vi.mock("@/features/ads/components/ads-attention-banners", () => ({
  AdsAttentionBanners: () => null,
}))
vi.mock("@chatbotx.io/business", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@chatbotx.io/business")>()),
  inboxService: {
    listAnalyticsFilterOptions: mocks.listAnalyticsFilterOptions,
  },
}))
vi.mock("@/features/ads/components/ads-time-view", () => ({
  AdsTimeView: ({
    inboxOptions,
    workspaceTimezone,
  }: {
    inboxOptions: { id: string }[]
    workspaceTimezone: string
  }) => (
    <span
      data-inboxes={inboxOptions.map((option) => option.id).join(",")}
      data-time-view
      data-timezone={workspaceTimezone}
    />
  ),
}))
vi.mock("@/features/ads/components/ads-campaigns-view", () => ({
  AdsCampaignsView: ({
    canManage,
    workspaceId,
  }: {
    canManage: boolean
    workspaceId: string
  }) => (
    <span
      data-campaigns-view={workspaceId}
      data-can-manage={String(canManage)}
    />
  ),
}))
vi.mock("@/features/ads/components/ads-creatives-view", () => ({
  AdsCreativesView: ({
    canManage,
    inboxOptions,
    workspaceId,
    workspaceTimezone,
  }: {
    canManage: boolean
    inboxOptions: { id: string }[]
    workspaceId: string
    workspaceTimezone: string
  }) => (
    <span
      data-can-manage={String(canManage)}
      data-creatives-view={workspaceId}
      data-inboxes={inboxOptions.map((option) => option.id).join(",")}
      data-timezone={workspaceTimezone}
    />
  ),
}))
vi.mock("@/features/ads/components/ads-attributed-view", () => ({
  AdsAttributedView: ({
    adsInboxOptions,
    canBroadcast,
    canManage,
    inboxOptions,
    workspaceTimezone,
  }: {
    adsInboxOptions: { id: string }[]
    canBroadcast: boolean
    canManage: boolean
    inboxOptions: { id: string }[]
    workspaceTimezone: string
  }) => (
    <span
      data-ads-inboxes={adsInboxOptions.map((option) => option.id).join(",")}
      data-ads-view
      data-can-broadcast={String(canBroadcast)}
      data-can-manage={String(canManage)}
      data-inboxes={inboxOptions.map((option) => option.id).join(",")}
      data-timezone={workspaceTimezone}
    />
  ),
}))
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }))
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}))
vi.mock("@/lib/workspace/resolve-hidden-features", () => ({
  resolveHiddenFeatures: mocks.hiddenFeatures,
}))
vi.mock("@/lib/auth/require-workspace-permission", () => ({
  requireWorkspaceMembership: mocks.requireWorkspaceMembership,
}))
vi.mock("@/features/ads/components/ads-page-header", () => ({
  AdsPageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}))
vi.mock("@/features/ads/lib/load-ads-inbox-options", () => ({
  loadAdsInboxOptions: mocks.loadAdsInboxOptions,
}))
vi.mock("@/features/ads/components/ads-overview-view", () => ({
  AdsOverviewView: ({
    canManage,
    inboxOptions,
    workspaceTimezone,
  }: {
    canManage: boolean
    inboxOptions: { id: string }[]
    workspaceTimezone: string
  }) => (
    <span
      data-can-manage={String(canManage)}
      data-inboxes={inboxOptions.map((option) => option.id).join(",")}
      data-timezone={workspaceTimezone}
      data-view
    />
  ),
}))
vi.mock("@/features/ads/components/ads-account-selection", () => ({
  AdsAccountSelection: () => null,
}))
vi.mock("@/features/ads/components/ads-connections-view", () => ({
  AdsConnectionsView: ({ canManage }: { canManage: boolean }) => (
    <span data-can-manage={String(canManage)} data-view />
  ),
}))
vi.mock("@/features/ads-connect/components/ads-connect-error-alert", () => ({
  AdsConnectErrorAlert: () => <span data-error-alert />,
}))
vi.mock("@/features/ads/components/ads-soon-card", () => ({
  AdsSoonCard: ({ slug }: { slug: string }) => <span data-soon={slug} />,
}))
vi.mock("@/features/ads/components/leads/ads-leads-view", () => ({
  AdsLeadsView: () => <span data-leads-view />,
}))
vi.mock("@/features/ads/components/leads/ads-leads-tabs", () => ({
  AdsLeadsTabs: ({
    active,
    tabs,
  }: {
    active: string
    tabs: readonly string[]
  }) => <span data-leads-tabs={active} data-tab-list={tabs.join(",")} />,
}))
vi.mock("@/features/ads/components/leads/ads-leads-google-setup", () => ({
  AdsLeadsGoogleSetup: () => <span data-google-setup />,
}))
vi.mock(
  "@/features/facebook-lead-ad-automation/components/facebook-lead-ads-table",
  () => ({ FacebookLeadAdsTable: () => <span data-leads-table /> }),
)
vi.mock(
  "@/features/facebook-lead-ad-automation/components/create-facebook-lead-ad-automation",
  () => ({ CreateFacebookLeadAdAutomationForm: () => <span data-create /> }),
)
vi.mock(
  "@/features/facebook-lead-ad-automation/components/edit-facebook-lead-ad-automation-form",
  () => ({ EditFacebookLeadAdAutomationForm: () => <span data-edit /> }),
)
vi.mock("@/features/facebook-lead-ad-automation/queries", () => ({
  listFacebookLeadAdsAutomations: mocks.listAutomations,
  getFacebookLeadAdAutomation: mocks.getAutomation,
}))
vi.mock(
  "@/features/integration-google-ads/components/stats/google-ads-stats-section",
  () => ({ GoogleAdsStatsSection: mocks.googleSection }),
)
vi.mock("@/components/section-error-boundary", () => ({
  SectionErrorBoundary: ({ children }: { children: ReactNode }) => children,
}))
vi.mock(
  "@/features/integration-google-ads/components/stats/stats-skeleton",
  () => ({ StatsSkeleton: () => null }),
)

const { default: OverviewPage } = await import(
  "../src/app/space/[workspaceId]/ads/(section)/overview/page"
)
const { default: AdsPage } = await import(
  "../src/app/space/[workspaceId]/ads/(section)/ad-performance/page"
)
const { default: CreativesPage, generateMetadata: creativesMetadata } =
  await import("../src/app/space/[workspaceId]/ads/(section)/creatives/page")
const { default: CampaignsPage } = await import(
  "../src/app/space/[workspaceId]/ads/(section)/campaigns/page"
)
const { default: TimePage } = await import(
  "../src/app/space/[workspaceId]/ads/(section)/time/page"
)
const { default: ConnectionsPage } = await import(
  "../src/app/space/[workspaceId]/ads/(section)/connections/page"
)
const { default: LeadsPage } = await import(
  "../src/app/space/[workspaceId]/ads/(section)/leads/page"
)
const { default: CreateLeadPage } = await import(
  "../src/app/space/[workspaceId]/ads/(section)/leads/create/page"
)
const { default: EditLeadPage } = await import(
  "../src/app/space/[workspaceId]/ads/(section)/leads/[id]/page"
)
const { default: ConversionsPage } = await import(
  "../src/app/space/[workspaceId]/ads/(section)/conversions/page"
)
const { default: SoonPage } = await import(
  "../src/app/space/[workspaceId]/ads/(section)/[slug]/page"
)

const asMember = (
  permissions: Partial<WorkspaceMemberPermissions>,
  timezone = "UTC",
) =>
  mocks.requireWorkspaceMembership.mockResolvedValue({
    targetWorkspace: { createdAt: new Date(2026, 10, 20), timezone },
    targetWorkspaceMember: { permissions },
  })

const html = (element: ReactElement) => renderToStaticMarkup(element)
const params = { workspaceId: "1" }
const searchParams = Promise.resolve({})

beforeEach(() => {
  vi.clearAllMocks()
})

describe("Overview page", () => {
  const open = async () =>
    html(
      (await OverviewPage({ params: Promise.resolve(params) })) as ReactElement,
    )

  test("shows the connect error alert next to the view", async () => {
    asMember({ superAdmin: true })

    const markup = await open()

    expect(markup).toContain("data-error-alert")
    expect(markup).toContain('data-can-manage="true"')
  })

  test("the view gets the workspace's ads-eligible inboxes for its Inbox filter", async () => {
    asMember({ superAdmin: true })

    expect(await open()).toContain('data-inboxes="11"')
    expect(mocks.loadAdsInboxOptions).toHaveBeenCalledWith("1")
  })

  test("the view gets the workspace timezone as the server resolves it", async () => {
    asMember({ superAdmin: true }, "Asia/Tokyo")
    expect(await open()).toContain('data-timezone="Asia/Tokyo"')

    asMember({ superAdmin: true }, "+07:00")
    expect(await open()).toContain('data-timezone="UTC"')
  })
})

describe("Ads page", () => {
  const open = async () =>
    html((await AdsPage({ params: Promise.resolve(params) })) as ReactElement)

  test("the view gets every inbox for its filters and the ads-eligible ones for its actions", async () => {
    asMember({ analytics: true }, "Asia/Tokyo")

    const markup = await open()

    expect(markup).toContain('data-inboxes="11,12"')
    expect(markup).toContain('data-ads-inboxes="11"')
    expect(markup).toContain('data-timezone="Asia/Tokyo"')
    expect(markup).toContain('data-can-manage="false"')
    expect(markup).toContain("data-error-alert")
  })

  test("opens with Meta hidden: the report counts every network", async () => {
    asMember({ superAdmin: true })
    mocks.hiddenFeatures.mockResolvedValueOnce(new Set(["ads.meta"]))

    expect(await open()).toContain("data-ads-view")
  })

  test("a member without ads or analytics gets a 404 and no inbox query runs", async () => {
    asMember({ contacts: true })

    await expect(open()).rejects.toThrow("notFound")
    expect(mocks.listAnalyticsFilterOptions).not.toHaveBeenCalled()
    expect(mocks.loadAdsInboxOptions).not.toHaveBeenCalled()
  })
})

describe("Time page", () => {
  const open = async () =>
    html((await TimePage({ params: Promise.resolve(params) })) as ReactElement)

  test("the view gets every inbox of the workspace, on any channel, and its timezone", async () => {
    asMember({ analytics: true }, "Asia/Tokyo")

    const markup = await open()

    expect(markup).toContain('data-inboxes="11,12"')
    expect(markup).toContain('data-timezone="Asia/Tokyo"')
    expect(mocks.listAnalyticsFilterOptions).toHaveBeenCalledWith("1")
  })

  test("a member without ads or analytics gets a 404 and no inbox query runs", async () => {
    asMember({ contacts: true })

    await expect(open()).rejects.toThrow("notFound")
    expect(mocks.listAnalyticsFilterOptions).not.toHaveBeenCalled()
  })
})

describe("Connections page", () => {
  const open = async () =>
    html(
      (await ConnectionsPage({
        params: Promise.resolve(params),
      })) as ReactElement,
    )

  test("a member without ads or analytics gets a 404", async () => {
    asMember({ contacts: true })

    await expect(open()).rejects.toThrow("notFound")
  })

  test("an analytics member sees the page without management rights", async () => {
    asMember({ analytics: true })

    const markup = await open()

    expect(markup).toContain('data-can-manage="false"')
    expect(markup).toContain("data-error-alert")
  })

  test("a member with ads may manage connections", async () => {
    asMember({ ads: true })

    expect(await open()).toContain('data-can-manage="true"')
  })
})

describe("Leads pages", () => {
  test("a member with no Ads permission gets the automations table alone, with no tabs", async () => {
    asMember({ contacts: true })

    const page = html(
      await LeadsPage({ params: Promise.resolve(params), searchParams }),
    )

    expect(page).toContain("data-leads-table")
    expect(page).not.toContain("data-leads-view")
    expect(page).not.toContain("data-leads-tabs")
  })

  test.each([
    ["ads without email and phone", { ads: true }],
    [
      "ads, email and phone, assigned contacts only",
      { ads: true, emailAndPhone: true, onlyAssignedContacts: true },
    ],
  ])("a member with %s gets the automations table, the forms and the Google tab, but no lead data", async (_label, permissions) => {
    asMember(permissions)

    const page = html(
      await LeadsPage({ params: Promise.resolve(params), searchParams }),
    )

    expect(page).toContain("data-leads-table")
    expect(page).not.toContain("data-leads-view")
    expect(page).toContain('data-leads-tabs="automations"')
    expect(page).toContain('data-tab-list="automations,forms,google"')
  })

  test("the Google tab opens the setup for a member with ads, and falls back to automations without", async () => {
    asMember({ ads: true, emailAndPhone: true })
    const google = html(
      await LeadsPage({
        params: Promise.resolve(params),
        searchParams: Promise.resolve({ tab: "google" }),
      }),
    )
    expect(google).toContain("data-google-setup")
    expect(google).not.toContain("data-leads-table")

    asMember({ contacts: true })
    const without = html(
      await LeadsPage({
        params: Promise.resolve(params),
        searchParams: Promise.resolve({ tab: "google" }),
      }),
    )
    expect(without).not.toContain("data-google-setup")
    expect(without).toContain("data-leads-table")
  })

  test.each([
    ["ads, email and phone", { ads: true, emailAndPhone: true }],
    ["super admin", { superAdmin: true }],
  ])("a member with %s opens the leads tab by default", async (_label, permissions) => {
    asMember(permissions)

    const page = html(
      await LeadsPage({ params: Promise.resolve(params), searchParams }),
    )

    expect(page).toContain("data-leads-view")
    expect(page).toContain('data-leads-tabs="leads"')
    expect(page).not.toContain("data-leads-table")
  })

  test("the automations tab keeps the table, the create form and an automation", async () => {
    asMember({ superAdmin: true })

    const page = html(
      await LeadsPage({
        params: Promise.resolve(params),
        searchParams: Promise.resolve({ tab: "automations" }),
      }),
    )
    expect(page).toContain("data-leads-table")
    expect(page).toContain('data-leads-tabs="automations"')
    expect(
      html(await CreateLeadPage({ params: Promise.resolve(params) })),
    ).toContain("data-create")
    expect(
      html(
        await EditLeadPage({ params: Promise.resolve({ ...params, id: "2" }) }),
      ),
    ).toContain("data-edit")
  })

  test("an automation id that is not an id is a 404", async () => {
    asMember({ ads: true })

    await expect(
      EditLeadPage({
        params: Promise.resolve({ workspaceId: "1", id: "x" }),
      }),
    ).rejects.toThrow("notFound")
    expect(mocks.getAutomation).not.toHaveBeenCalled()
  })
})

describe("Conversions page", () => {
  const open = async () =>
    html(
      await ConversionsPage({
        params: Promise.resolve(params),
        searchParams,
      }),
    )

  test.each([
    ["a super admin", { superAdmin: true }],
    ["an ads member", { ads: true }],
    ["an analytics-only member", { analytics: true }],
  ])("%s sees the Google Ads statistics", async (_label, permissions) => {
    asMember(permissions)

    expect(await open()).toContain("data-google-section")
  })

  test("a member with neither ads nor analytics gets a 404, and no Google query runs", async () => {
    asMember({ conversions: true })

    await expect(open()).rejects.toThrow("notFound")
    expect(mocks.googleSection).not.toHaveBeenCalled()
  })

  test("ads.google hidden is a 404 and runs no query, for a super admin too", async () => {
    asMember({ superAdmin: true })
    mocks.hiddenFeatures.mockResolvedValueOnce(new Set(["ads.google"]))

    await expect(open()).rejects.toThrow("notFound")
    expect(mocks.googleSection).not.toHaveBeenCalled()
  })

  test("ads hidden is a 404 for every page of the section", async () => {
    asMember({ superAdmin: true })
    mocks.hiddenFeatures.mockResolvedValueOnce(new Set(["ads"]))

    await expect(open()).rejects.toThrow("notFound")
  })
})

describe("Soon pages", () => {
  const open = async (slug: string) =>
    html(await SoonPage({ params: Promise.resolve({ ...params, slug }) }))

  test.each([
    "audiences",
    "automation-rules",
  ])("%s opens its page with the title and the card for a member who can read Ads", async (slug) => {
    asMember({ analytics: true })

    const markup = await open(slug)

    expect(markup).toContain(`data-soon="${slug}"`)
    expect(markup).toContain("<h1>ads.nav.")
  })

  test("a slug that is not announced is a 404, even for a super admin", async () => {
    asMember({ superAdmin: true })

    await expect(open("reports")).rejects.toThrow("notFound")
    await expect(open("toString")).rejects.toThrow("notFound")
  })

  test("a member who cannot read Ads, and ads.meta hidden, get a 404", async () => {
    asMember({ contacts: true })
    await expect(open("campaigns")).rejects.toThrow("notFound")

    asMember({ superAdmin: true })
    mocks.hiddenFeatures.mockResolvedValueOnce(new Set(["ads.meta"]))
    await expect(open("audiences")).rejects.toThrow("notFound")
  })

  test("creatives is no longer announced: its own static page serves it", async () => {
    asMember({ analytics: true })

    await expect(open("creatives")).rejects.toThrow("notFound")
  })

  test("campaigns is no longer an announced page: its own page serves it", async () => {
    asMember({ analytics: true })

    await expect(open("campaigns")).rejects.toThrow("notFound")
  })
})

describe("Creatives page", () => {
  const open = async () =>
    html(
      (await CreativesPage({
        params: Promise.resolve(params),
      })) as ReactElement,
    )

  test("the view gets every inbox of the workspace, its timezone and the manage right", async () => {
    asMember({ ads: true }, "Asia/Tokyo")

    const markup = await open()

    expect(markup).toContain('data-creatives-view="1"')
    expect(markup).toContain('data-inboxes="11,12"')
    expect(markup).toContain('data-timezone="Asia/Tokyo"')
    expect(markup).toContain('data-can-manage="true"')
    expect(markup).toContain("data-error-alert")
    expect(mocks.listAnalyticsFilterOptions).toHaveBeenCalledWith("1")
  })

  test("an analytics member reads the page without the manage right", async () => {
    asMember({ analytics: true })

    expect(await open()).toContain('data-can-manage="false"')
  })

  test("a member without ads or analytics, and ads.meta hidden, get a 404 and no inbox query runs", async () => {
    asMember({ contacts: true })
    await expect(open()).rejects.toThrow("notFound")

    asMember({ superAdmin: true })
    mocks.hiddenFeatures.mockResolvedValueOnce(new Set(["ads.meta"]))
    await expect(open()).rejects.toThrow("notFound")
    expect(mocks.listAnalyticsFilterOptions).not.toHaveBeenCalled()
  })

  test("the tab title is the page name", async () => {
    expect(await creativesMetadata()).toEqual({ title: "ads.nav.creatives" })
  })
})

describe("Campaigns page", () => {
  const open = async () =>
    html(
      (await CampaignsPage({
        params: Promise.resolve(params),
      })) as ReactElement,
    )

  test("a member who can read Ads gets the tab with their workspace", async () => {
    asMember({ analytics: true })

    expect(await open()).toContain('data-campaigns-view="1"')
  })

  test("only a member with the ads key may share a saved view: the page passes that rule down", async () => {
    asMember({ analytics: true })
    expect(await open()).toContain('data-can-manage="false"')

    asMember({ ads: true })
    expect(await open()).toContain('data-can-manage="true"')
  })

  test("a member without ads or analytics gets a 404", async () => {
    asMember({ contacts: true })

    await expect(open()).rejects.toThrow("notFound")
  })

  test("with every ad network hidden there is nothing to list: a 404", async () => {
    asMember({ superAdmin: true })
    mocks.hiddenFeatures.mockResolvedValueOnce(
      new Set(["ads.meta", "ads.google", "ads.tiktok"]),
    )

    await expect(open()).rejects.toThrow("notFound")
  })
})
