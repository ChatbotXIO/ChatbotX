import { ProvidersView } from "@/features/ai-platform/components/providers/providers-view"
import { loadAiPlatformPage } from "@/features/ai-platform/lib/load-page"

/** AI Platform keys, models, cost prices and markup (reseller scope). */
export default async function AiPlatformProvidersPage() {
  const { config } = await loadAiPlatformPage("reseller")
  return <ProvidersView config={config} scopeKind="reseller" />
}
