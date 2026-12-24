import {
  BotIcon,
  Building2Icon,
  CircleHelpIcon,
  Grid2x2PlusIcon,
  KeyRoundIcon,
  LayoutTemplateIcon,
  ListTodoIcon,
  MailIcon,
  PackageIcon,
  PaletteIcon,
  RadioTowerIcon,
  ScrollTextIcon,
  SendIcon,
  ShieldCheckIcon,
  StoreIcon,
  UsersIcon,
  WalletIcon,
} from "lucide-react"

type AdminNavItem = {
  title: string
  url: string
  icon: typeof KeyRoundIcon
  crossZone?: boolean
}

type AdminNavGroup = {
  /** Key under `manageSidebar`. */
  labelKey: string
  items: AdminNavItem[]
}

/**
 * The `/admin` sidebar, grouped by function. Empty groups are dropped.
 * Every item except License needs an entitled license (`entitled`); License is
 * shown on any non-cloud enterprise deployment so an admin without a license
 * can still open it and activate. The portal's Customers and Unapplied payments
 * links also skip the license gate; they need a connected portal instead.
 */
export function buildAdminNavGroups({
  t,
  entitled,
  licenseFeatures,
  cloud,
  enterprise,
  billing,
  portalConnected,
}: {
  t: (key: string) => string
  entitled: boolean
  licenseFeatures: { auditLog: boolean; customBranding: boolean }
  cloud: boolean
  enterprise: boolean
  /** `isBillingEnabled()`: the licensed plans/top-up portal is mounted. */
  billing: boolean
  /** A portal URL is configured, so `/portal/*` is forwarded. */
  portalConnected: boolean
}): AdminNavGroup[] {
  const selfHostedEntitled = !cloud && entitled

  const workspaces: AdminNavItem[] = [
    {
      title: t("platformAdmin.workspaces.title"),
      url: "/admin/workspaces",
      icon: Building2Icon,
    },
    {
      title: t("platformAdmin.workspaces.deletedTitle"),
      url: "/admin/workspaces/deleted",
      icon: Building2Icon,
    },
    {
      title: t("channels.title"),
      url: "/admin/platform-channels",
      icon: RadioTowerIcon,
    },
    {
      title: t("platformDefaultTemplate.title"),
      url: "/admin/default-template",
      icon: LayoutTemplateIcon,
    },
    {
      title: t("templateStore.title"),
      url: "/admin/template-store",
      icon: StoreIcon,
    },
  ]

  const configuration: AdminNavItem[] = [
    {
      title: t("platformAdmin.platformCredentials.title"),
      url: "/admin/platform-credentials",
      icon: Grid2x2PlusIcon,
    },
    {
      title: t("aiPlatform.title"),
      url: "/admin/ai-platform",
      icon: BotIcon,
    },
  ]
  if (selfHostedEntitled) {
    configuration.push({
      title: t("platformAdmin.smtp.title"),
      url: "/admin/smtp",
      icon: SendIcon,
    })
    if (licenseFeatures.customBranding) {
      configuration.push(
        {
          title: t("platformBranding.title"),
          url: "/admin/branding",
          icon: PaletteIcon,
        },
        {
          title: t("platformEmailTemplates.title"),
          url: "/admin/email-templates",
          icon: MailIcon,
        },
      )
    }
  }
  if (entitled) {
    configuration.push({
      title: t("platformAdmin.helpItems.title"),
      url: "/admin/help-items",
      icon: CircleHelpIcon,
    })
  }

  const access: AdminNavItem[] = []
  if (entitled) {
    access.push({
      title: t("platformAdmin.admins.title"),
      url: "/admin/admins",
      icon: ShieldCheckIcon,
    })
    if (licenseFeatures.auditLog) {
      access.push({
        title: t("platformAdmin.auditLogs.title"),
        url: "/admin/audit-logs",
        icon: ScrollTextIcon,
      })
    }
  }

  const licensing: AdminNavItem[] = []
  if (!cloud) {
    if (enterprise) {
      licensing.push({
        title: t("platformAdmin.license.title"),
        url: "/admin/license",
        icon: KeyRoundIcon,
      })
    }
    if (entitled && billing) {
      // Not the end-user billing page: this is the portal where the admin
      // configures plans and top-up packs. A separate app behind `/portal`.
      licensing.push({
        title: t("manageSidebar.portalBilling"),
        url: "/portal",
        icon: PackageIcon,
        crossZone: true,
      })
    }
    // No license gate: existing customers and payments still need handling
    // after the license expires or loses billing. The portal enforces access.
    if (enterprise && portalConnected) {
      licensing.push(
        {
          title: t("manageSidebar.portalCustomers"),
          url: "/portal/customers",
          icon: UsersIcon,
          crossZone: true,
        },
        {
          title: t("manageSidebar.portalUnappliedPayments"),
          url: "/portal/unapplied-payments",
          icon: WalletIcon,
          crossZone: true,
        },
      )
    }
  }

  const tools: AdminNavItem[] = [
    {
      title: t("platformAdmin.queues.title"),
      url: "/developer/queues",
      icon: ListTodoIcon,
      crossZone: true,
    },
  ]

  return [
    { labelKey: "workspacesGroup", items: workspaces },
    { labelKey: "configurationGroup", items: configuration },
    { labelKey: "administrationGroup", items: access },
    { labelKey: "licensingGroup", items: licensing },
    { labelKey: "toolsGroup", items: tools },
  ].filter((g) => g.items.length > 0)
}
