import { isPlatformAiProvidersEnabled } from "@chatbotx.io/business"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { Suspense } from "react"
import { ManageAiProviders } from "@/features/ai-providers/manage-ai-providers"

/** Super-admin only (gated by the `/admin` layout) and only while the gate is on. */
export default async function AdminAiProvidersPage() {
  if (!isPlatformAiProvidersEnabled()) {
    return notFound()
  }
  const t = await getTranslations()

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h3 className="font-bold text-lg sm:text-xl">
          {t("platformAiProviders.title")}
        </h3>
        <p className="text-muted-foreground text-sm">
          {t("platformAiProviders.description")}
        </p>
      </div>

      <Suspense>
        <ManageAiProviders userId={undefined} />
      </Suspense>
    </div>
  )
}
