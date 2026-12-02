import { isPlatformAiProvidersEnabled } from "@chatbotx.io/business"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { Suspense } from "react"
import { ManageAiProviders } from "@/features/ai-providers/manage-ai-providers"
import { getManageAccess, isSubAccountUser } from "../reseller-guard"

/**
 * A reseller's own AI keys. Only the root-tenant user (the reseller, or a user
 * with the own-credentials entitlement) may manage them: a sub-account's
 * workspaces always use its reseller's key, so a key of its own is never used.
 * `/manage/layout` already 404s anyone without the entitlement.
 */
export default async function ManageAiProvidersPage() {
  if (!isPlatformAiProvidersEnabled()) {
    return notFound()
  }
  const { user } = await getManageAccess()
  if (!user || (await isSubAccountUser(user.id))) {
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
          {t("platformAiProviders.ownerDescription")}
        </p>
      </div>

      <Suspense>
        <ManageAiProviders userId={user.id} />
      </Suspense>
    </div>
  )
}
