import { UsageView } from "@/features/ai-platform/components/usage/usage-view"
import { requireAiPlatformScope } from "@/features/ai-platform/scope"

/** AI Platform usage of the platform scope's tenant. */
export default async function AiPlatformUsagePage() {
  await requireAiPlatformScope("platform")
  return <UsageView scopeKind="platform" />
}
