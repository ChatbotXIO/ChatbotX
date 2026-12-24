import type { HiddenFeature } from "@chatbotx.io/database/partials"
import {
  ChartNoAxesColumnIcon,
  ClockIcon,
  CrosshairIcon,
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
  | (typeof ADS_SOON_PAGES)[AdsSoonSlug]["labelKey"]

type AdsNavGroupKey =
  | "ads.nav.groupResources"
  | "ads.nav.groupTracking"
  | "ads.nav.groupSettings"

interface AdsMenuContext {
  hiddenFeatures: ReadonlySet<HiddenFeature>
  permissions: PermissionsInput
}

interface AdsMenuItemRule {
  icon: LucideIcon
  /** Page visibility from the Ads permission matrix; menu visibility is not authorization. */
  isVisible: (context: AdsMenuContext) => boolean
  labelKey: AdsNavLabelKey
  path: string
  /** Announced, not built yet: shown with a "Soon" badge and never the first page. */
  soon?: true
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

/** Connections lists Meta Ads and Google Ads, and Ads and Time count every network: with both hidden neither has anything to show. */
const isAnyNetworkVisible = (context: AdsMenuContext) =>
  canReadAds(context) &&
  (isMetaVisible(context) || !isHidden(context, "ads.google"))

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
        isVisible: isMetaReportVisible,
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
      soonItem("campaigns"),
      {
        labelKey: "ads.nav.clickToMessage",
        path: "click-to-message",
        icon: SendIcon,
        isVisible: (context) => canManageAds(context) && isMetaVisible(context),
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
        isVisible: isAnyNetworkVisible,
      },
    ],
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
): {
  firstUrl: string | undefined
  routePrefix: string
  groups: AdsMenuGroup[]
} {
  const routePrefix = `/space/${workspaceId}/ads/`
  const context: AdsMenuContext = { permissions, hiddenFeatures }
  const sectionVisible = !isHidden(context, "ads")
  const groups = ADS_MENU_GROUPS.map((group) => ({
    labelKey: group.labelKey,
    items: group.items
      .filter((item) => sectionVisible && item.isVisible(context))
      .map((item) => ({
        labelKey: item.labelKey,
        url: `${routePrefix}${item.path}`,
        icon: item.icon,
        soon: item.soon === true,
      })),
  })).filter((group) => group.items.length > 0)
  const firstUrl = groups
    .flatMap((group) => group.items)
    .find((item) => !item.soon)?.url
  return { firstUrl, routePrefix, groups }
}
