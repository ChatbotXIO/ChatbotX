import type { LucideIcon } from "lucide-react"
import {
  BarChart2,
  Globe,
  Layers,
  LayoutList,
  Mail,
  Package,
  Settings,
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

/** Sidebar group an item belongs to: reseller admin, what is sold, or configuration. */
export type PortalNavGroup = "saas" | "billing" | "settings"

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
]

/** Splits the flag-filtered config into the three sidebar groups, order kept. */
export function groupPortalNav<T extends { group: PortalNavGroup }>(
  items: T[],
): Record<PortalNavGroup, T[]> {
  return {
    saas: items.filter((i) => i.group === "saas"),
    billing: items.filter((i) => i.group === "billing"),
    settings: items.filter((i) => i.group === "settings"),
  }
}
