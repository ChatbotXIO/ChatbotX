import type { PlatformAiCapability } from "@chatbotx.io/business/ai-platform/client"
import type { AiPlatformStatusResource } from "../schema/public"

export function aiPlatformModelOptions(
  status: AiPlatformStatusResource | undefined,
  capability: PlatformAiCapability,
) {
  return (status?.models ?? [])
    .filter((entry) => entry.capabilities.includes(capability))
    .map((entry) => ({
      label: entry.name ?? entry.providerModel ?? entry.model,
      value: entry.model,
    }))
}
