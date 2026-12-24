import "server-only"

import { aiProviderLabels } from "@chatbotx.io/ai/models"
import { tenantService } from "@chatbotx.io/business"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { getTranslations } from "next-intl/server"
import { loadAiPlatformPage } from "../lib/load-page"
import type { AiPlatformScopeKind } from "../schema/action"
import { AiPlatformTabs } from "./ai-platform-tabs"

const descriptionKeyByScope = {
  platform: "aiPlatform.description",
  reseller: "aiPlatform.resellerDescription",
} as const satisfies Record<AiPlatformScopeKind, string>

/**
 * The part shared by the AI Platform sub-pages: title, description, whose
 * configuration this is, the running provider, and the route tabs. Re-checks
 * the scope itself; every page under it checks again (a layout is not an
 * authorization boundary).
 */
export async function AiPlatformShell({
  scopeKind,
  children,
}: {
  scopeKind: AiPlatformScopeKind
  children: React.ReactNode
}) {
  const [{ scope, config }, t] = await Promise.all([
    loadAiPlatformPage(scopeKind),
    getTranslations(),
  ])
  const tenantName =
    scope.kind === "reseller"
      ? (await tenantService.findByOwner(scope.userId))?.brandName?.trim()
      : undefined
  let scopeLabel = t("aiPlatform.header.scopePlatform")
  if (scope.kind === "reseller") {
    scopeLabel = tenantName
      ? t("aiPlatform.header.scopeResellerNamed", { name: tenantName })
      : t("aiPlatform.header.scopeReseller")
  }
  const running = config.providers.find((provider) => provider.isActive)

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-bold text-lg sm:text-xl">
            {t("aiPlatform.title")}
          </h3>
          <Badge variant="outline">{scopeLabel}</Badge>
          {running ? (
            <Badge variant="secondary">
              {t("aiPlatform.header.runningProvider", {
                provider: aiProviderLabels[running.provider],
              })}
            </Badge>
          ) : (
            <Badge variant="destructive">
              {t("aiPlatform.header.noRunningProvider")}
            </Badge>
          )}
        </div>
        <p className="text-muted-foreground text-sm">
          {t(descriptionKeyByScope[scopeKind])}
        </p>
      </div>
      <AiPlatformTabs scopeKind={scopeKind} />
      {children}
    </div>
  )
}
