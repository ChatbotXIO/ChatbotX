import {
  getLicenseEntitlements,
  isBillingEnabled,
  isSuperAdmin,
} from "@chatbotx.io/business"
import { notFound } from "next/navigation"
import { LicenseNoticeBanner } from "@/enterprise/features/platform-license/license-notice-banner"
import { getLicenseNoticesForAdmin } from "@/enterprise/features/platform-license/queries"
import { AdminSidebar } from "@/features/admin/components/admin-sidebar"
import { ManageLayout } from "@/features/manage/manage-layout"
import { enforcePasswordCurrent } from "@/lib/auth/require-password-current"
import { getCurrentUser } from "@/lib/auth/utils"
import { logger } from "@/lib/log"
import { portalInternalUrl } from "@/lib/portal-rewrites"

let portalUrlWarned = false

/**
 * Platform-operator console. Gated to the persisted platform admin row.
 */
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const user = await getCurrentUser()
  if (!(user && (await isSuperAdmin(user)))) {
    return notFound()
  }

  enforcePasswordCurrent(user)
  const [entitlements, licenseNotices, billingEnabled] = await Promise.all([
    getLicenseEntitlements(),
    getLicenseNoticesForAdmin(),
    isBillingEnabled(),
  ])

  const portalConnected = Boolean(portalInternalUrl())

  if (billingEnabled && !portalUrlWarned && !portalConnected) {
    portalUrlWarned = true
    logger.error(
      "Billing is on but PORTAL_INTERNAL_URL is unset or malformed; /pricing, /checkout and /portal will not be forwarded",
    )
  }

  return (
    <ManageLayout
      sidebar={
        <AdminSidebar
          billingEnabled={billingEnabled}
          licenseFeatures={{
            auditLog: entitlements.has("auditLog"),
            customBranding: entitlements.has("customBranding"),
          }}
          portalConnected={portalConnected}
          showEnterpriseItems={entitlements.enterprise}
        />
      }
    >
      <LicenseNoticeBanner notices={licenseNotices} />
      {children}
    </ManageLayout>
  )
}
