"use client"

import { aiProviderLabels } from "@chatbotx.io/ai/models"
import type { AiPlatformProviderConfig } from "@chatbotx.io/business/ai-platform"
import type { PlatformAiProvider } from "@chatbotx.io/database/partials"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { cn } from "@chatbotx.io/ui/lib/utils"
import { useTranslations } from "next-intl"

type ProviderStatus = "active" | "hasKey" | "empty"

const statusKeys = {
  active: "aiPlatform.provider.statusActive",
  hasKey: "aiPlatform.provider.statusHasKey",
  empty: "aiPlatform.provider.statusEmpty",
} as const satisfies Record<ProviderStatus, string>

const statusVariants = {
  active: "default",
  hasKey: "secondary",
  empty: "outline",
} as const satisfies Record<ProviderStatus, "default" | "secondary" | "outline">

export const providerStatusOf = (
  config: Pick<AiPlatformProviderConfig, "isActive" | "hasKey">,
): ProviderStatus => {
  if (config.isActive) {
    return "active"
  }
  return config.hasKey ? "hasKey" : "empty"
}

/** Left column: every provider with its status; picks the one shown on the right. */
export function ProviderList({
  providers,
  selected,
  onSelect,
}: {
  providers: AiPlatformProviderConfig[]
  selected: PlatformAiProvider
  onSelect: (provider: PlatformAiProvider) => void
}) {
  const t = useTranslations()

  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle>{t("aiPlatform.provider.listTitle")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-1 px-2">
        {providers.map((provider) => {
          const status = providerStatusOf(provider)
          const isSelected = provider.provider === selected
          const label = aiProviderLabels[provider.provider]
          return (
            <button
              aria-pressed={isSelected}
              className={cn(
                "flex w-full items-center gap-3 rounded-md border border-transparent px-3 py-2.5 text-start text-sm transition-colors hover:bg-accent",
                isSelected && "border-primary/40 bg-primary/5",
              )}
              key={provider.provider}
              onClick={() => onSelect(provider.provider)}
              type="button"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "flex size-9 shrink-0 items-center justify-center rounded-md font-semibold",
                  provider.hasKey
                    ? "bg-foreground text-background"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {label.charAt(0)}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">{label}</span>
                <span className="text-muted-foreground text-xs">
                  {provider.hasKey
                    ? t("aiPlatform.provider.keyAndModels", {
                        enabled: provider.models.length,
                        total: provider.entries.length,
                      })
                    : t("aiPlatform.provider.noKey")}
                </span>
              </span>
              <Badge variant={statusVariants[status]}>
                {t(statusKeys[status])}
              </Badge>
            </button>
          )
        })}
      </CardContent>
    </Card>
  )
}
