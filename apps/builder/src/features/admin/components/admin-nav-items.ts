import {
  CircleHelpIcon,
  CreditCardIcon,
  KeyRoundIcon,
  MailIcon,
  PaletteIcon,
  ScrollTextIcon,
  SendIcon,
  ShieldCheckIcon,
} from "lucide-react"

type AdminNavItem = {
  title: string
  url: string
  icon: typeof KeyRoundIcon
  crossZone?: boolean
}

/**
 * Items of the Administration group. Every item except License needs an
 * entitled license (`entitled`); License is shown on any non-cloud enterprise
 * deployment so an admin without a license can still open it and activate.
 */
export function buildAdministrationItems({
  t,
  entitled,
  licenseFeatures,
  cloud,
  enterprise,
  billing = false,
}: {
  t: (key: string) => string
  entitled: boolean
  licenseFeatures: { auditLog: boolean; customBranding: boolean }
  cloud: boolean
  enterprise: boolean
  /** `isBillingEnabled()`: the licensed billing portal is mounted. */
  billing?: boolean
}): AdminNavItem[] {
  const items: AdminNavItem[] = []

  if (entitled) {
    items.push({
      title: t("platformAdmin.admins.title"),
      url: "/admin/admins",
      icon: ShieldCheckIcon,
    })
    if (licenseFeatures.auditLog) {
      items.push({
        title: t("platformAdmin.auditLogs.title"),
        url: "/admin/audit-logs",
        icon: ScrollTextIcon,
      })
    }
  }

  if (!cloud) {
    if (enterprise) {
      items.push({
        title: t("platformAdmin.license.title"),
        url: "/admin/license",
        icon: KeyRoundIcon,
      })
    }
    if (entitled) {
      if (billing) {
        // The portal is a separate app behind the `/portal` proxy.
        items.push({
          title: t("billing.title"),
          url: "/portal",
          icon: CreditCardIcon,
          crossZone: true,
        })
      }
      items.push({
        title: t("platformAdmin.smtp.title"),
        url: "/admin/smtp",
        icon: SendIcon,
      })
      if (licenseFeatures.customBranding) {
        items.push(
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
  }

  if (entitled) {
    items.push({
      title: t("platformAdmin.helpItems.title"),
      url: "/admin/help-items",
      icon: CircleHelpIcon,
    })
  }

  return items
}
