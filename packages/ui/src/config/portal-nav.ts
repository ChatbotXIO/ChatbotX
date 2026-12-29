import type { LucideIcon } from "lucide-react"
import {
  BarChart2,
  BotIcon,
  CircleHelpIcon,
  Globe,
  Grid2x2PlusIcon,
  KeyRound,
  Layers,
  LayoutList,
  LayoutTemplateIcon,
  Mail,
  MailIcon,
  Package,
  PaletteIcon,
  RadioTowerIcon,
  Settings,
  StoreIcon,
  UserPlus,
} from "lucide-react"

/**
 * Reseller capability flags. Enterprise (`apps/portal`) filters nav items by
 * the user's flags; cloud-edition OSS shows the full set (no per-flag gating).
 */
export type PortalSaasFlag = "saasMode" | "whiteLabel"

/** The reseller's resolved capability flags, keyed by {@link PortalSaasFlag}. */
export type PortalSaasFlags = Record<PortalSaasFlag, boolean>

/** i18n keys (see `manageSidebar` in the OSS builder messages). */
export type PortalSaasNavKey =
  | "portalUsers"
  | "portalWorkspaces"
  | "portalPlans"
  | "portalTopUpPacks"
  | "portalUsage"
  | "portalCustomDomain"
  | "portalPaymentProcessor"
  | "portalSmtp"
  | "portalResellerApi"

/** Sidebar group an item belongs to: reseller admin, what is sold, or configuration. */
type PortalNavGroup = "saas" | "billing" | "settings"

export type PortalSaasNavConfig = {
  key: PortalSaasNavKey
  group: PortalNavGroup
  /**
   * Path relative to the portal app root, WITHOUT the `/portal` basePath
   * prefix. Enterprise uses it as-is (basePath adds `/portal`); the OSS
   * cloud manage sidebar prepends `/portal` for its cross-zone links.
   */
  pathSuffix: string
  icon: LucideIcon
  /** Reseller capability this item requires (enterprise gates on it). */
  requires: PortalSaasFlag
}

/**
 * The canonical reseller-portal SaaS nav: a single source of truth for the
 * item set, order, and icons shared by both the enterprise portal sidebar and
 * the OSS cloud manage sidebar. The pricing-page entry is rendered separately
 * (it is a smart, domain-aware item), so it is intentionally not listed here.
 */
export const portalSaasNavConfigs: PortalSaasNavConfig[] = [
  {
    key: "portalUsers",
    group: "saas",
    pathSuffix: "/sub-accounts",
    icon: UserPlus,
    requires: "whiteLabel",
  },
  {
    key: "portalWorkspaces",
    group: "saas",
    pathSuffix: "/workspaces",
    icon: Layers,
    requires: "whiteLabel",
  },
  {
    key: "portalPlans",
    group: "billing",
    pathSuffix: "/plans",
    icon: LayoutList,
    requires: "whiteLabel",
  },
  {
    key: "portalTopUpPacks",
    group: "billing",
    pathSuffix: "/top-up-packs",
    icon: Package,
    requires: "saasMode",
  },
  {
    key: "portalUsage",
    group: "saas",
    pathSuffix: "/usage",
    icon: BarChart2,
    requires: "whiteLabel",
  },
  {
    key: "portalCustomDomain",
    group: "saas",
    pathSuffix: "/custom-domain",
    icon: Globe,
    requires: "whiteLabel",
  },
  {
    key: "portalPaymentProcessor",
    group: "settings",
    pathSuffix: "/settings/payment-processor",
    icon: Settings,
    requires: "saasMode",
  },
  {
    key: "portalSmtp",
    group: "settings",
    pathSuffix: "/settings/smtp",
    icon: Mail,
    requires: "whiteLabel",
  },
  {
    key: "portalResellerApi",
    group: "settings",
    pathSuffix: "/settings/reseller-api",
    icon: KeyRound,
    requires: "whiteLabel",
  },
]

/** Splits the flag-filtered config into the three sidebar groups, order kept. */
export function groupPortalNav<T extends { group: PortalNavGroup }>(
  items: T[],
): Record<PortalNavGroup, T[]> {
  return items.reduce<Record<PortalNavGroup, T[]>>(
    (groups, item) => {
      groups[item.group].push(item)
      return groups
    },
    { saas: [], billing: [], settings: [] },
  )
}

export type PortalPlatformNavKey =
  | "platformCredentials"
  | "channels"
  | "aiPlatform"
  | "defaultTemplate"
  | "templateStore"
  | "platformBranding"
  | "emailTemplates"
  | "helpLinks"

/** The permissions that decide which Platform items a user sees. */
export type PortalPlatformPermissions = {
  /** May use its own platform credentials. */
  canManageCredentials: boolean
  /** Is an `active` reseller tenant. */
  canManageReseller: boolean
}

export type PortalPlatformNavConfig = {
  key: PortalPlatformNavKey
  /**
   * Builder app path. These pages live in the builder, not the portal app, so
   * enterprise must link to them cross-zone, without the `/portal` basePath.
   */
  path: string
  icon: LucideIcon
  requires: keyof PortalPlatformPermissions
}

/**
 * The canonical Platform nav (item set, order, icons) shared by the enterprise
 * portal sidebar and the OSS cloud manage sidebar.
 */
export const portalPlatformNavConfigs: PortalPlatformNavConfig[] = [
  {
    key: "platformCredentials",
    path: "/manage/platform-credentials",
    icon: Grid2x2PlusIcon,
    requires: "canManageCredentials",
  },
  {
    key: "channels",
    path: "/manage/platform-channels",
    icon: RadioTowerIcon,
    requires: "canManageReseller",
  },
  {
    key: "aiPlatform",
    path: "/manage/ai-platform",
    icon: BotIcon,
    requires: "canManageReseller",
  },
  {
    key: "defaultTemplate",
    path: "/manage/default-template",
    icon: LayoutTemplateIcon,
    requires: "canManageReseller",
  },
  {
    key: "templateStore",
    path: "/manage/template-store",
    icon: StoreIcon,
    requires: "canManageReseller",
  },
  {
    key: "platformBranding",
    path: "/manage/branding",
    icon: PaletteIcon,
    requires: "canManageReseller",
  },
  {
    key: "emailTemplates",
    path: "/manage/email-templates",
    icon: MailIcon,
    requires: "canManageReseller",
  },
  {
    key: "helpLinks",
    path: "/manage/help-items",
    icon: CircleHelpIcon,
    requires: "canManageReseller",
  },
]

/** The Platform items this user may see, order kept. */
export function filterPortalPlatformNav(
  permissions: PortalPlatformPermissions,
): PortalPlatformNavConfig[] {
  return portalPlatformNavConfigs.filter((item) => permissions[item.requires])
}
