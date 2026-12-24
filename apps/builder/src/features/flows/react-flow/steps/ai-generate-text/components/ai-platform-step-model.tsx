"use client"

import type { PlatformAiCapability } from "@chatbotx.io/business/ai-platform/client"
import { AiPlatformWarning } from "@/features/ai-platform/components/ai-platform-warning-badge"
import { useAiPlatformStatus } from "@/features/ai-platform/hooks/use-ai-platform-status"
import { aiPlatformModelOptions } from "@/features/ai-platform/lib/model-options"

export function AiPlatformStepModel({
  capability,
  model,
}: {
  capability: PlatformAiCapability
  model?: string
}) {
  const { data: status } = useAiPlatformStatus()
  const options = aiPlatformModelOptions(status, capability)
  const selected =
    options.find((entry) => entry.value === model?.trim()) ??
    options.find((entry) => entry.value === status?.defaultModels[capability])

  return (
    <div className="flex min-w-0 flex-col items-center gap-2">
      {selected && (
        <span
          className="max-w-full truncate text-muted-foreground text-sm"
          title={selected.label}
        >
          {selected.label}
        </span>
      )}
      <AiPlatformWarning
        capability={capability}
        context="flow"
        model={model}
        status={status}
      />
    </div>
  )
}
