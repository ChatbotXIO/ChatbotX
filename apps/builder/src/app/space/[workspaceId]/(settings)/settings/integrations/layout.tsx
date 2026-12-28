import { aiPlatformWorkspaceService } from "@chatbotx.io/business/ai-platform"
import { userQuotaService } from "@chatbotx.io/business/user-quota"
import { getIdFromParams } from "@chatbotx.io/utils"
import { getTranslations } from "next-intl/server"
import type { ReactNode } from "react"
import { NoticeAlert } from "@/components/notice-alert"
import { INTEGRATION_SETTINGS_REGISTRY } from "@/features/integrations/settings-registry"
import { IntegrationsAccordionShell } from "./integrations-accordion-shell"

type SettingIntegrationLayoutProps = {
  children?: ReactNode
  params: Promise<{ workspaceId: string }>
}

// Server shell: rows come from INTEGRATION_SETTINGS_REGISTRY; the active
// provider's page renders as {children} inside its accordion panel. Visiting
// /settings/integrations executes zero provider pages (index) or exactly one
// (open panel) — previously all 18 parallel-route slots ran server-side on
// every visit. Conditional rows (`onlyWhen`) are resolved here, from cached
// reads only.
export default async function SettingIntegrationLayout({
  children,
  params,
}: SettingIntegrationLayoutProps) {
  const workspaceId = getIdFromParams(await params, "workspaceId")
  const needsAiPlatform = INTEGRATION_SETTINGS_REGISTRY.some(
    (entry) => entry.onlyWhen === "aiPlatformAvailable",
  )
  const aiPlatformAvailable =
    needsAiPlatform && workspaceId
      ? await aiPlatformWorkspaceService.isAvailable({ workspaceId })
      : false
  const hiddenSlugs = INTEGRATION_SETTINGS_REGISTRY.filter(
    (entry) => entry.onlyWhen === "aiPlatformAvailable" && !aiPlatformAvailable,
  ).map((entry) => entry.slug)

  const t = await getTranslations()
  const ownAiKeysBlocked = workspaceId
    ? await userQuotaService.isOwnAiKeyBlockedInWorkspace(workspaceId)
    : false

  return (
    <>
      {ownAiKeysBlocked ? (
        <NoticeAlert role="status" tone="default">
          {t("integrations.ownAiKeysBlocked")}
        </NoticeAlert>
      ) : null}
      <IntegrationsAccordionShell hiddenSlugs={hiddenSlugs}>
        {children}
      </IntegrationsAccordionShell>
    </>
  )
}
