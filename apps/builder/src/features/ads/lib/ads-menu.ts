import type {
  AdvertisingNetwork,
  HiddenFeature,
} from "@chatbotx.io/database/partials"
import {
  ChartNoAxesColumnIcon,
  ClockIcon,
  CrosshairIcon,
  LayersIcon,
  Link2Icon,
  type LucideIcon,
  MegaphoneIcon,
  SendIcon,
  SettingsIcon,
  UsersIcon,
} from "lucide-react"
import {
  hasAdsReadAccess,
  hasWorkspacePermission,
  type PermissionsInput,
} from "@/lib/auth/permission-routes"
import { ADS_SOON_PAGES, type AdsSoonSlug } from "./ads-soon-pages"

type AdsNavLabelKey =
  | "ads.nav.overview"
  | "ads.nav.adPerformance"
  | "ads.nav.time"
  | "ads.nav.clickToMessage"
  | "ads.nav.leads"
  | "ads.nav.conversions"
  | "ads.nav.connections"
  | "ads.nav.trackingLinks"
  | "ads.nav.campaigns"
  | (typeof ADS_SOON_PAGES)[AdsSoonSlug]["labelKey"]

type AdsNavGroupKey =
  | "ads.nav.groupResources"
  | "ads.nav.groupTracking"
  | "ads.nav.groupSettings"

interface AdsMenuContext {
  hiddenFeatures: ReadonlySet<HiddenFeature>
  /** Hidden networks the workspace still holds a connection of: their management pages stay reachable. */
  networksWithConnection: ReadonlySet<AdvertisingNetwork>
  permissions: PermissionsInput
}

interface AdsMenuItemRule {
  icon: LucideIcon
  /** Page visibility from the Ads permission matrix; menu visibility is not authorization. */
  isVisible: (context: AdsMenuContext) => boolean
  labelKey: AdsNavLabelKey
  /** Manages existing connections: stays even when the tenant hides all of Ads, while a connection exists. */
  managesConnections?: true
  path: string
  /** Announced, not built yet: shown with a "Soon" badge and never the first page. */
  soon?: true
  /** A tab of another page: reachable by its URL and from that page's tabs, never listed in the sidebar (the page guard still checks this rule). */
  tab?: true
}

interface AdsMenuGroupRule {
  items: readonly AdsMenuItemRule[]
  /** Absent for the unlabeled lead group. */
  labelKey?: AdsNavGroupKey
}

/** Whether the tenant hides `feature`; hiding `ads` hides every Ads feature. The one rule the menu, the page guards and the Tools cards share. */
export const isAdsFeatureHidden = (
  hiddenFeatures: ReadonlySet<HiddenFeature>,
  feature: HiddenFeature,
): boolean => hiddenFeatures.has("ads") || hiddenFeatures.has(feature)

const isHidden = (context: AdsMenuContext, feature: HiddenFeature) =>
  isAdsFeatureHidden(context.hiddenFeatures, feature)

/** The report pages: `ads` or `analytics`. */
const canReadAds = (context: AdsMenuContext) =>
  hasAdsReadAccess(context.permissions)

/** Click to Message Ads is a manage page: `ads` only. */
const canManageAds = (context: AdsMenuContext) =>
  hasWorkspacePermission(context.permissions, "ads")

const isMetaVisible = (context: AdsMenuContext) =>
  !isHidden(context, "ads.meta")

/** The Meta report pages (and the announced pages beside them): report read rule and `ads.meta`. */
const isMetaReportVisible = (context: AdsMenuContext) =>
  canReadAds(context) && isMetaVisible(context)

/** The Conversions page shows the Google Ads statistics: report read rule and `ads.google`. */
const isConversionsVisible = (context: AdsMenuContext) =>
  canReadAds(context) && !isHidden(context, "ads.google")

/** Overview, Ads and Time count every network: with all of them hidden none has anything to show. */
const isAnyNetworkVisible = (context: AdsMenuContext) =>
  canReadAds(context) &&
  (isMetaVisible(context) ||
    !isHidden(context, "ads.google") ||
    !isHidden(context, "ads.tiktok"))

/** Connections lists every network a connection can be made or still managed for (an existing connection of a hidden one included). */
const isConnectionsVisible = (context: AdsMenuContext) =>
  isAnyNetworkVisible(context) ||
  (canReadAds(context) && context.networksWithConnection.size > 0)

/** Click-to-Message connections are Meta's: managed while Meta is visible or one still exists. */
const isClickToMessageVisible = (context: AdsMenuContext) =>
  canManageAds(context) &&
  (isMetaVisible(context) || context.networksWithConnection.has("meta"))

/** A "Soon" page follows the Meta report pages. */
const soonItem = (slug: AdsSoonSlug): AdsMenuItemRule => ({
  labelKey: ADS_SOON_PAGES[slug].labelKey,
  icon: ADS_SOON_PAGES[slug].icon,
  path: slug,
  soon: true,
  isVisible: isMetaReportVisible,
})

const ADS_MENU_GROUPS: readonly AdsMenuGroupRule[] = [
  {
    items: [
      {
        labelKey: "ads.nav.overview",
        path: "overview",
        icon: ChartNoAxesColumnIcon,
        // Our own numbers for every network; the Meta report parts show only with Meta.
        isVisible: isAnyNetworkVisible,
      },
      {
        labelKey: "ads.nav.adPerformance",
        path: "ad-performance",
        icon: MegaphoneIcon,
        // Our numbers for every network: no Meta needed.
        isVisible: isAnyNetworkVisible,
      },
      {
        labelKey: "ads.nav.time",
        path: "time",
        icon: ClockIcon,
        isVisible: isAnyNetworkVisible,
      },
      {
        labelKey: "ads.nav.clickToMessage",
        path: "click-to-message",
        icon: SendIcon,
        isVisible: isClickToMessageVisible,
        managesConnections: true,
      },
      {
        labelKey: "ads.nav.leads",
        path: "leads",
        icon: UsersIcon,
        // Lead Ads stay open to every member, as before the Ads section.
        isVisible: isMetaVisible,
      },
    ],
  },
  {
    labelKey: "ads.nav.groupResources",
    items: [soonItem("creatives"), soonItem("audiences")],
  },
  {
    labelKey: "ads.nav.groupTracking",
    items: [
      {
        labelKey: "ads.nav.conversions",
        path: "conversions",
        icon: CrosshairIcon,
        isVisible: isConversionsVisible,
      },
      {
        labelKey: "ads.nav.trackingLinks",
        path: "tracking-links",
        icon: Link2Icon,
        // Links count for the networks we cannot read: no Meta or Google needed.
        isVisible: canReadAds,
      },
      soonItem("automation-rules"),
    ],
  },
  {
    labelKey: "ads.nav.groupSettings",
    items: [
      {
        labelKey: "ads.nav.connections",
        path: "connections",
        icon: SettingsIcon,
        isVisible: isConnectionsVisible,
        managesConnections: true,
      },
    ],
  },
]

/** Pages that are tabs of a listed page: not in the sidebar, but guarded by the same rules. */
const ADS_TAB_PAGES: readonly AdsMenuItemRule[] = [
  {
    labelKey: "ads.nav.campaigns",
    path: "campaigns",
    icon: LayersIcon,
    // The tree of every network's campaigns, ad sets and ads: one read rule, any visible network.
    isVisible: isAnyNetworkVisible,
    tab: true,
  },
]

interface AdsMenuItem {
  icon: LucideIcon
  labelKey: AdsNavLabelKey
  soon: boolean
  url: string
}

interface AdsMenuGroup {
  items: AdsMenuItem[]
  labelKey?: AdsNavGroupKey
}

/** The Ads sidebar menu for one member: only the pages they may see, empty groups dropped. `firstUrl` is the first visible built page, never a "Soon" one (undefined when there is none). */
export function buildAdsMenu(
  workspaceId: string,
  permissions: PermissionsInput,
  hiddenFeatures: ReadonlySet<HiddenFeature> = new Set(),
  networksWithConnection: ReadonlySet<AdvertisingNetwork> = new Set(),
): {
  firstUrl: string | undefined
  /** Every page the member may open: the sidebar's and the tabs'. */
  pageUrls: ReadonlySet<string>
  routePrefix: string
  groups: AdsMenuGroup[]
} {
  const routePrefix = `/space/${workspaceId}/ads/`
  const context: AdsMenuContext = {
    permissions,
    hiddenFeatures,
    networksWithConnection,
  }
  // Hiding all of Ads keeps only the pages that manage connections the workspace still holds.
  const isItemAllowed = (item: AdsMenuItemRule) =>
    !isHidden(context, "ads") ||
    (item.managesConnections === true && networksWithConnection.size > 0)
  const groups = ADS_MENU_GROUPS.map((group) => ({
    labelKey: group.labelKey,
    items: group.items
      .filter((item) => isItemAllowed(item) && item.isVisible(context))
      .map((item) => ({
        labelKey: item.labelKey,
        url: `${routePrefix}${item.path}`,
        icon: item.icon,
        soon: item.soon === true,
      })),
  })).filter((group) => group.items.length > 0)
  const items = groups.flatMap((group) => group.items)
  const firstUrl = items.find((item) => !item.soon)?.url
  const pageUrls = new Set([
    ...items.map((item) => item.url),
    ...ADS_TAB_PAGES.filter(
      (item) => isItemAllowed(item) && item.isVisible(context),
    ).map((item) => `${routePrefix}${item.path}`),
  ])
  return { firstUrl, pageUrls, routePrefix, groups }
}
