import { aiPlatformWorkspaceService } from "@chatbotx.io/business/ai-platform"
import { getIdFromParams } from "@chatbotx.io/utils"
import type { ReactNode } from "react"
import {
  findLeadConnectorConnection,
  isLeadConnectorConfigured,
} from "@/features/integration-lead-connector/lib/load-lead-connector"
import { INTEGRATION_SETTINGS_REGISTRY } from "@/features/integrations/settings-registry"
import { resolveLeadConnectorName } from "@/lib/workspace/resolve-lead-connector-name"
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
  const conditions = new Set(
    INTEGRATION_SETTINGS_REGISTRY.map((entry) => entry.onlyWhen),
  )
  const available = {
    aiPlatformAvailable:
      conditions.has("aiPlatformAvailable") && workspaceId
        ? await aiPlatformWorkspaceService.isAvailable({ workspaceId })
        : false,
    // Kept visible for an existing connection, so it can still be disconnected
    // after the app keys are gone.
    leadConnectorAvailable:
      conditions.has("leadConnectorAvailable") && workspaceId
        ? (await isLeadConnectorConfigured(workspaceId)) ||
          Boolean(await findLeadConnectorConnection(workspaceId))
        : false,
  }
  const hiddenSlugs = INTEGRATION_SETTINGS_REGISTRY.filter(
    (entry) => entry.onlyWhen && !available[entry.onlyWhen],
  ).map((entry) => entry.slug)
  const labelOverrides: Record<string, string> =
    workspaceId && available.leadConnectorAvailable
      ? { crm: await resolveLeadConnectorName(workspaceId) }
      : {}

  return (
    <IntegrationsAccordionShell
      hiddenSlugs={hiddenSlugs}
      labelOverrides={labelOverrides}
    >
      {children}
    </IntegrationsAccordionShell>
  )
}
