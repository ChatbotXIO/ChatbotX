import { UsageView } from "@/features/ai-platform/components/usage/usage-view"
import { requireAiPlatformScope } from "@/features/ai-platform/scope"

/** AI Platform usage of the reseller scope's tenant. */
export default async function AiPlatformUsagePage() {
  await requireAiPlatformScope("reseller", "usage")
  return <UsageView scopeKind="reseller" />
}
