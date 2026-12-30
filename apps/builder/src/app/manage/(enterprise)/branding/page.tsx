import { tenantService } from "@chatbotx.io/business"
import { ROOT_TENANT_ID } from "@chatbotx.io/database/schema"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { Suspense } from "react"
import { LeadConnectorNameSettings } from "@/enterprise/features/platform-branding/lead-connector-name-settings"
import { PlatformBrandingSettings } from "@/enterprise/features/platform-branding/platform-branding-settings"
import { TenantSignupSettings } from "@/enterprise/features/platform-branding/tenant-signup-settings"
import { getCurrentUserId } from "@/lib/auth/utils"

export default async function ManageBrandingPage() {
  const t = await getTranslations()

  const userId = await getCurrentUserId()
  if (!userId) {
    return notFound()
  }

  const setting = await tenantService.findByOwner(userId)
  // The root tenant always resolves to the default name.
  const defaultName = await tenantService.resolveLeadConnectorName({
    tenantId: ROOT_TENANT_ID,
  })

  return (
    <div className="space-y-4">
      <h3 className="font-bold text-lg sm:text-xl">
        {t("platformBranding.title")}
      </h3>

      <TenantSignupSettings signupDisabled={setting?.signupDisabled ?? false} />

      <LeadConnectorNameSettings
        defaultName={defaultName}
        name={setting?.leadConnectorName ?? ""}
      />

      <Suspense>
        <PlatformBrandingSettings setting={setting} />
      </Suspense>
    </div>
  )
}
