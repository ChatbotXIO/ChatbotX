import {
  hasEnterpriseFeatures,
  isPlatformAiProvidersEnabled,
  isSuperAdmin,
} from "@chatbotx.io/business"
import { notFound } from "next/navigation"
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
  const showEnterpriseItems = await hasEnterpriseFeatures()

  return (
    <ManageLayout
      sidebar={
        <AdminSidebar
          showAiProviders={isPlatformAiProvidersEnabled()}
          showEnterpriseItems={showEnterpriseItems}
        />
      }
    >
      {children}
    </ManageLayout>
  )
}
