import type {
  AdvertisingNetwork,
  HiddenFeature,
  WorkspaceMemberPermissions,
} from "@chatbotx.io/database/partials"
import { describe, expect, test } from "vitest"
import { buildAdsMenu } from "@/features/ads/lib/ads-menu"

const NONE = {} as WorkspaceMemberPermissions
const only = (value: Partial<WorkspaceMemberPermissions>) =>
  value as WorkspaceMemberPermissions

const paths = (
  permissions: WorkspaceMemberPermissions,
  hidden: readonly HiddenFeature[] = [],
) =>
  buildAdsMenu("w1", permissions, new Set(hidden)).groups.flatMap((group) =>
    group.items.map((item) => item.url.replace("/space/w1/ads/", "")),
  )

const BUILT = [
  "overview",
  "ad-performance",
  "time",
  "click-to-message",
  "leads",
  "tracking-links",
  "creatives",
]
const SOON = ["audiences", "automation-rules"]

describe("buildAdsMenu", () => {
  test("a super admin sees every page and the announced ones in their groups", () => {
    const menu = buildAdsMenu("w1", only({ superAdmin: true }))

    expect(menu.routePrefix).toBe("/space/w1/ads/")
    expect(menu.groups.map((group) => group.labelKey)).toEqual([
      undefined,
      "ads.nav.groupResources",
      "ads.nav.groupTracking",
      "ads.nav.groupSettings",
    ])
    expect(
      menu.groups.map((group) =>
        group.items.map((item) => item.url.replace("/space/w1/ads/", "")),
      ),
    ).toEqual([
      ["overview", "ad-performance", "time", "click-to-message", "leads"],
      ["creatives", "audiences"],
      ["conversions", "tracking-links", "automation-rules"],
      ["connections"],
    ])
  })

  test("only the announced pages are flagged soon", () => {
    const items = buildAdsMenu("w1", only({ ads: true })).groups.flatMap(
      (group) => group.items,
    )

    expect(
      items.filter((item) => item.soon).map((item) => item.labelKey),
    ).toEqual(["ads.nav.audiences", "ads.nav.automationRules"])
  })

  test("a member with ads sees every page", () => {
    expect(paths(only({ ads: true }))).toEqual([
      "overview",
      "ad-performance",
      "time",
      "click-to-message",
      "leads",
      "creatives",
      "audiences",
      "conversions",
      "tracking-links",
      "automation-rules",
      "connections",
    ])
  })

  test("an analytics-only member sees the report pages and announced ones but not Click to Message", () => {
    expect(paths(only({ analytics: true }))).toEqual([
      "overview",
      "ad-performance",
      "time",
      "leads",
      "creatives",
      "audiences",
      "conversions",
      "tracking-links",
      "automation-rules",
      "connections",
    ])
  })

  test("Campaigns is a tab of Ads: never in the sidebar, reachable by the members who read Ads on a visible network", () => {
    const pages = (
      permissions: WorkspaceMemberPermissions,
      hidden: readonly HiddenFeature[] = [],
    ) => [...buildAdsMenu("w1", permissions, new Set(hidden)).pageUrls]
    const campaigns = "/space/w1/ads/campaigns"

    expect(paths(only({ superAdmin: true }))).not.toContain("campaigns")
    expect(pages(only({ ads: true }))).toContain(campaigns)
    expect(pages(only({ analytics: true }))).toContain(campaigns)
    expect(pages(NONE)).not.toContain(campaigns)
    // One network left is enough; with every network hidden there is nothing to list.
    expect(pages(only({ ads: true }), ["ads.meta", "ads.google"])).toContain(
      campaigns,
    )
    expect(
      pages(only({ ads: true }), ["ads.meta", "ads.google", "ads.tiktok"]),
    ).not.toContain(campaigns)
    expect(pages(only({ ads: true }), ["ads"])).not.toContain(campaigns)
  })

  test("Tracking links are open to a member who may read Ads, and to nobody else", () => {
    expect(paths(only({ analytics: true }))).toContain("tracking-links")
    expect(paths(only({ ads: true }))).toContain("tracking-links")
    expect(paths(NONE)).not.toContain("tracking-links")
  })

  test("an absent ads key is false: analytics never grants Click to Message", () => {
    expect(paths(only({ analytics: true, ads: false }))).not.toContain(
      "click-to-message",
    )
  })

  test("a member with neither ads nor analytics sees Leads alone, no announced page", () => {
    expect(paths(NONE)).toEqual(["leads"])
    expect(paths(only({ flows: true, conversions: true }))).toEqual(["leads"])
  })

  test("hiding ads.meta drops the Meta pages and every announced page, and their groups, but keeps Overview, Ads, Time, Conversions and Connections", () => {
    const menu = buildAdsMenu(
      "w1",
      only({ superAdmin: true }),
      new Set(["ads.meta"]),
    )

    expect(menu.groups.map((group) => group.labelKey)).toEqual([
      undefined,
      "ads.nav.groupTracking",
      "ads.nav.groupSettings",
    ])
    expect(paths(only({ superAdmin: true }), ["ads.meta"])).toEqual([
      "overview",
      "ad-performance",
      "time",
      "conversions",
      "tracking-links",
      "connections",
    ])
  })

  test("Creatives is a built page of the Meta report pages: read access and ads.meta", () => {
    const item = (
      permissions: WorkspaceMemberPermissions,
      hidden: HiddenFeature[] = [],
    ) =>
      buildAdsMenu("w1", permissions, new Set(hidden))
        .groups.flatMap((group) => group.items)
        .find((entry) => entry.url === "/space/w1/ads/creatives")

    expect(item(only({ analytics: true }))?.soon).toBe(false)
    expect(item(only({ ads: true }))?.labelKey).toBe("ads.nav.creatives")
    expect(item(only({ ads: true }), ["ads.meta"])).toBeUndefined()
    expect(item(NONE)).toBeUndefined()
  })

  test("hiding ads.google drops Conversions but keeps the announced pages", () => {
    const visible = paths(only({ ads: true }), ["ads.google"])

    expect(visible).not.toContain("conversions")
    expect(visible).toEqual(expect.arrayContaining(SOON))
    expect(visible).toEqual(expect.arrayContaining(BUILT))
  })

  test("Connections and Overview need one ad network visible: with every network hidden they would be empty", () => {
    expect(paths(only({ ads: true }), ["ads.google"])).toContain("connections")
    expect(paths(only({ ads: true }), ["ads.meta"])).toContain("connections")
    // A TikTok-only tenant still reaches Overview and Connections.
    expect(
      paths(only({ superAdmin: true }), ["ads.meta", "ads.google"]),
    ).toEqual(
      expect.arrayContaining(["overview", "connections", "tracking-links"]),
    )
    // Tracking links count Zalo, LINE and Telegram: they need no ad network.
    expect(
      paths(only({ superAdmin: true }), [
        "ads.meta",
        "ads.google",
        "ads.tiktok",
      ]),
    ).toEqual(["tracking-links"])
  })

  test("a hidden network the workspace still has a connection of keeps its management pages, nothing else", () => {
    const menuPaths = (
      hidden: HiddenFeature[],
      connected: AdvertisingNetwork[],
    ) =>
      buildAdsMenu(
        "w1",
        only({ superAdmin: true }),
        new Set(hidden),
        new Set(connected),
      )
        .groups.flatMap((group) => group.items)
        .map((item) => item.url.replace("/space/w1/ads/", ""))
    expect(menuPaths(["ads"], ["meta"])).toEqual([
      "click-to-message",
      "connections",
    ])
    expect(menuPaths(["ads"], [])).toEqual([])
    expect(
      menuPaths(["ads.meta", "ads.google", "ads.tiktok"], ["google"]),
    ).toEqual(["tracking-links", "connections"])
  })

  test("hiding ads removes the whole menu", () => {
    expect(paths(only({ superAdmin: true }), ["ads"])).toEqual([])
  })
})

describe("buildAdsMenu firstUrl", () => {
  test("a membership-only member lands on Ads → Leads", () => {
    expect(buildAdsMenu("w1", NONE).firstUrl).toBe("/space/w1/ads/leads")
  })

  test("is never an announced page", () => {
    const menu = buildAdsMenu("w1", only({ superAdmin: true }))

    expect(menu.firstUrl).toBe("/space/w1/ads/overview")
    expect(
      menu.groups
        .flatMap((group) => group.items)
        .find((item) => item.url === menu.firstUrl)?.soon,
    ).toBe(false)
  })

  test("is undefined when no page is visible", () => {
    expect(
      buildAdsMenu("w1", NONE, new Set(["ads.meta"])).firstUrl,
    ).toBeUndefined()
  })
})

describe("buildAdsMenu activeItemFor", () => {
  const activeFor = (
    page: string,
    permissions = only({ superAdmin: true }),
    hidden: readonly HiddenFeature[] = [],
  ) =>
    buildAdsMenu("w1", permissions, new Set(hidden))
      .activeItemFor(`/space/w1/ads/${page}`)
      ?.url.replace("/space/w1/ads/", "")

  test.each([
    "overview",
    "ad-performance",
    "time",
    "click-to-message",
    "leads",
    "conversions",
    "tracking-links",
    "connections",
    ...SOON,
  ])("%s highlights itself", (page) => {
    expect(activeFor(page)).toBe(page)
  })

  test.each([
    ["leads/create", "leads"],
    ["leads/42", "leads"],
    ["campaigns", "ad-performance"],
  ])("%s belongs to %s", (page, item) => {
    expect(activeFor(page)).toBe(item)
  })

  test.each([
    "connections/google-ads",
    "overview/extra",
    "leads-archive",
    "analytics",
    "unknown",
  ])("%s has no menu item", (page) => {
    expect(activeFor(page)).toBeUndefined()
  })

  test("a page or tab the member may not open has none", () => {
    expect(activeFor("campaigns", NONE)).toBeUndefined()
    expect(activeFor("overview", NONE)).toBeUndefined()
    expect(
      activeFor("creatives", only({ ads: true }), ["ads.meta"]),
    ).toBeUndefined()
    expect(activeFor("campaigns", only({ ads: true }), ["ads"])).toBeUndefined()
  })

  test("is nothing outside the section and for another workspace", () => {
    const menu = buildAdsMenu("w1", only({ superAdmin: true }))

    expect(menu.activeItemFor("/space/w1/inbox")).toBeUndefined()
    expect(menu.activeItemFor("/space/w2/ads/overview")).toBeUndefined()
  })
})
