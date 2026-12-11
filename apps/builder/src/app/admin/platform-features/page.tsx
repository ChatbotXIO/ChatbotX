import { tenantService } from "@chatbotx.io/business"
import { getTranslations } from "next-intl/server"
import { PlatformFeaturesSettings } from "@/features/platform-features/platform-features-settings"

export default async function AdminPlatformFeaturesPage() {
  const t = await getTranslations("platformFeatures")
  const flags = await tenantService.getPlatformFeatureFlags()

  return (
    <div className="space-y-4">
      <h3 className="font-bold text-lg sm:text-xl">{t("title")}</h3>
      <PlatformFeaturesSettings flags={flags} />
    </div>
  )
}
