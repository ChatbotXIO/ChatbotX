import {
  hasEnterpriseFeatures,
  hasLicenseFeature,
  isSuperAdmin,
} from "@chatbotx.io/business"
import { notFound } from "next/navigation"
import { LicenseNoticeBanner } from "@/enterprise/features/platform-license/license-notice-banner"
import { getLicenseNoticesForAdmin } from "@/enterprise/features/platform-license/queries"
import { AdminSidebar } from "@/features/admin/components/admin-sidebar"
import { ManageLayout } from "@/features/manage/manage-layout"
import { enforcePasswordCurrent } from "@/lib/auth/require-password-current"
import { getCurrentUser } from "@/lib/auth/utils"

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
  const [showEnterpriseItems, auditLog, customBranding, licenseNotices] =
    await Promise.all([
      hasEnterpriseFeatures(),
      hasLicenseFeature("auditLog"),
      hasLicenseFeature("customBranding"),
      getLicenseNoticesForAdmin(),
    ])

  return (
    <ManageLayout
      sidebar={
        <AdminSidebar
          licenseFeatures={{ auditLog, customBranding }}
          showEnterpriseItems={showEnterpriseItems}
        />
      }
    >
      <LicenseNoticeBanner notices={licenseNotices} />
      {children}
    </ManageLayout>
  )
}
