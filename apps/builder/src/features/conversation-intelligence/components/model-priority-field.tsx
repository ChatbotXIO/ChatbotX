"use client"
import {
  type AIAgentModelConfig,
  intelligenceModelKey as keyOf,
} from "@chatbotx.io/database/partials"
import { Input } from "@chatbotx.io/ui/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@chatbotx.io/ui/components/ui/select"
import { useTranslations } from "next-intl"
import { getAiProviderLabelKey } from "@/features/ai-agents/lib/ai-provider-label"
import type { IntelligenceModelCatalog } from "../schema/resource"

export function connectedIntelligenceModels(
  catalog: IntelligenceModelCatalog,
  saved: AIAgentModelConfig[],
) {
  return catalog
    .filter((entry) => entry.available)
    .map((entry) => {
      const selected = saved.find((model) => keyOf(model) === entry.key)
      // Older settings stored an empty Platform model to follow its default.
      if (entry.key === "aiPlatform" && !selected?.model) {
        return entry.config
      }
      return selected ?? entry.config
    })
}
export function ModelPriorityField({
  value,
  onChange,
  catalog,
  disabled,
}: {
  value: AIAgentModelConfig[]
  onChange: (value: AIAgentModelConfig[]) => void
  catalog: IntelligenceModelCatalog
  disabled: boolean
}) {
  const t = useTranslations("conversationIntelligence")
  const tc = useTranslations()
  const label = (model: AIAgentModelConfig) =>
    "integrationId" in model
      ? (catalog.find((entry) => entry.key === keyOf(model))?.name ??
        tc("aiProviders.openaiCompatible"))
      : tc(getAiProviderLabelKey("kind" in model ? model.kind : model.provider))
  const connected = connectedIntelligenceModels(catalog, value)
  return (
    <div className="space-y-6">
      {connected.map((model, index) => {
        const option = catalog.find((entry) => entry.key === keyOf(model))
        return (
          <div className="space-y-3" key={keyOf(model)}>
            <p className="text-sm">
              <bdi>{label(model)}</bdi>
            </p>
            {option?.custom || !option ? (
              <Input
                aria-label={t("model")}
                disabled={disabled}
                onChange={(event) =>
                  onChange(
                    connected.map((item, i) =>
                      i === index
                        ? { ...item, model: event.target.value }
                        : item,
                    ),
                  )
                }
                value={model.model}
              />
            ) : (
              <Select
                disabled={disabled}
                items={
                  option.models.some((item) => item.value === model.model)
                    ? option.models
                    : [
                        ...option.models,
                        { value: model.model, label: model.model },
                      ]
                }
                onValueChange={(selected) =>
                  typeof selected === "string" &&
                  onChange(
                    connected.map((item, i) =>
                      i === index
                        ? {
                            ...item,
                            model: selected,
                          }
                        : item,
                    ),
                  )
                }
                value={model.model}
              >
                <SelectTrigger aria-label={t("model")} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {model.model &&
                    !option.models.some(
                      (item) => item.value === model.model,
                    ) && (
                      <SelectItem value={model.model}>{model.model}</SelectItem>
                    )}
                  {option.models.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        )
      })}
    </div>
  )
}
