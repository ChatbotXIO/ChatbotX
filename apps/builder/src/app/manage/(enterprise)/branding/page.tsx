import { tenantService } from "@chatbotx.io/business"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { Suspense } from "react"
import { LegalPagesSettings } from "@/enterprise/features/legal-pages/components/legal-pages-settings"
import { loadLegalPagesState } from "@/enterprise/features/legal-pages/lib/load-legal-pages-state"
import { PlatformBrandingSettings } from "@/enterprise/features/platform-branding/platform-branding-settings"
import { TenantSignupSettings } from "@/enterprise/features/platform-branding/tenant-signup-settings"
import { getCurrentUserId } from "@/lib/auth/utils"

export default async function ManageBrandingPage() {
  const t = await getTranslations()

  const userId = await getCurrentUserId()
  if (!userId) {
    return notFound()
  }

  const [setting, legalPages] = await Promise.all([
    tenantService.findByOwner(userId),
    loadLegalPagesState(userId),
  ])

  return (
    <div className="space-y-4">
      <h3 className="font-bold text-lg sm:text-xl">
        {t("platformBranding.title")}
      </h3>

      <TenantSignupSettings signupDisabled={setting?.signupDisabled ?? false} />

      <Suspense>
        <PlatformBrandingSettings setting={setting} />
      </Suspense>

      {legalPages ? <LegalPagesSettings initialState={legalPages} /> : null}
    </div>
  )
}
