"use client"

import {
  type AIAgentModelConfig,
  isAiPlatformModelConfig,
} from "@chatbotx.io/database/partials"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useTranslations } from "next-intl"
import { useId } from "react"
import { useWatch } from "react-hook-form"
import { AiPlatformModelSelect } from "@/features/ai-platform/components/ai-platform-model-select"
import { AiPlatformWarningBadge } from "@/features/ai-platform/components/ai-platform-warning-badge"
import { useAiPlatformStatus } from "@/features/ai-platform/hooks/use-ai-platform-status"

/**
 * "Use AI Platform" for an AI Agent: on puts `{ kind: "aiPlatform" }` first
 * in the agent's model chain (the other models stay as its fallback), off
 * takes it out. Shown when the workspace has AI Platform turned on, or when
 * the agent already uses it (so it can be turned off and its warning seen).
 */
export function AiAgentPlatformModelField({
  models,
  onAdd,
  onRemove,
}: {
  models: AIAgentModelConfig[]
  /** Put `{ kind: "aiPlatform", model: "" }` first in the chain. */
  onAdd: () => void
  onRemove: (index: number) => void
}) {
  const t = useTranslations()
  const switchId = useId()
  const { data: status } = useAiPlatformStatus()
  const index = models.findIndex(isAiPlatformModelConfig)
  const usable = Boolean(status?.enabled && status.available)
  const watched = useWatch({ name: "models" }) as
    | AIAgentModelConfig[]
    | undefined
  const model = index >= 0 ? watched?.[index]?.model : undefined

  if (!usable && index < 0) {
    return null
  }

  return (
    <div className="flex flex-col gap-3 rounded-md border p-4">
      <div className="flex items-start gap-3">
        <Switch
          checked={index >= 0}
          disabled={!usable && index < 0}
          id={switchId}
          onCheckedChange={(checked) => {
            if (checked) {
              onAdd()
            } else if (index >= 0) {
              onRemove(index)
            }
          }}
        />
        <div className="flex flex-col gap-1">
          <Label htmlFor={switchId}>{t("aiPlatform.agent.use")}</Label>
          <p className="text-muted-foreground text-xs">
            {t("aiPlatform.agent.description")}
          </p>
        </div>
      </div>
      {index >= 0 && (
        <>
          <AiPlatformWarningBadge
            capability="chat"
            context="agent"
            model={model}
          />
          <AiPlatformModelSelect
            capability="chat"
            name={`models.${index}.model`}
          />
        </>
      )}
    </div>
  )
}
