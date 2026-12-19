"use client"

import { aiProviderLabels } from "@chatbotx.io/ai/models"
import type { AiPlatformWorkspaceStatus } from "@chatbotx.io/business/ai-platform"
import type { PlatformAiCreditPrice } from "@chatbotx.io/business/ai-platform/client"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@chatbotx.io/ui/components/ui/table"
import { useRouter } from "next/navigation"
import { useFormatter, useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { SettingRow } from "@/components/setting-row"
import { updateAiPlatformAction } from "../actions/update-ai-platform.action"

type AiPlatformIntegrationCardProps = {
  workspaceId: string
  status: AiPlatformWorkspaceStatus
}

/**
 * The workspace's AI Platform entry on the Integrations page: the on/off
 * switch, the provider, the owner's AI credits and the models with their
 * price in credits. Only rendered while the platform offers it.
 */
export function AiPlatformIntegrationCard({
  workspaceId,
  status,
}: AiPlatformIntegrationCardProps) {
  const t = useTranslations()
  const format = useFormatter()
  const router = useRouter()

  const update = useAction(updateAiPlatformAction.bind(null, workspaceId), {
    onSuccess: () => router.refresh(),
  })
  const enabled = update.isPending
    ? (update.input?.enabled ?? status.enabled)
    : status.enabled

  const credits = (value: number) =>
    format.number(value, { maximumFractionDigits: 3 })

  const formatPrice = (price: PlatformAiCreditPrice): string => {
    switch (price.type) {
      case "token":
        return t("aiPlatform.models.creditToken", {
          input: credits(price.inputPer1M),
          output: credits(price.outputPer1M),
        })
      case "embedding":
        return t("aiPlatform.models.creditEmbedding", {
          input: credits(price.inputPer1M),
        })
      case "perMinute":
        return t("aiPlatform.flow.perMinutePrice", {
          price: credits(price.perMinute),
        })
      default:
        return t("aiPlatform.models.creditPerCall", {
          perCall: credits(price.perCall),
        })
    }
  }

  const defaultCapabilitiesOf = (model: string) =>
    Object.entries(status.defaultModels)
      .filter(([, defaultModel]) => defaultModel === model)
      .map(([capability]) => capability)

  return (
    <div className="flex flex-col gap-4">
      <SettingRow
        description={t("aiPlatform.workspace.enableDescription")}
        label={t("aiPlatform.workspace.enableLabel")}
      >
        <div className="flex flex-col gap-1">
          <Switch
            aria-label={t("aiPlatform.workspace.enableLabel")}
            checked={enabled}
            disabled={update.isPending}
            onCheckedChange={(checked) => update.execute({ enabled: checked })}
          />
          {update.result.serverError && (
            <p className="text-destructive text-sm" role="alert">
              {update.result.serverError}
            </p>
          )}
        </div>
      </SettingRow>

      {status.provider && (
        <SettingRow label={t("aiPlatform.workspace.provider")}>
          <span className="text-sm">{aiProviderLabels[status.provider]}</span>
        </SettingRow>
      )}

      <SettingRow
        description={t("aiPlatform.workspace.creditsDescription")}
        label={t("aiPlatform.credits.title")}
      >
        <dl className="grid grid-cols-3 gap-2 text-sm">
          <div>
            <dt className="text-muted-foreground">
              {t("aiPlatform.credits.limit")}
            </dt>
            <dd>{credits(status.credits.limit)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {t("aiPlatform.credits.used")}
            </dt>
            <dd>{credits(status.credits.used)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">
              {t("aiPlatform.credits.remaining")}
            </dt>
            <dd
              className={
                status.credits.remaining <= 0 ? "text-destructive" : undefined
              }
            >
              {credits(status.credits.remaining)}
            </dd>
          </div>
        </dl>
      </SettingRow>

      <div className="flex flex-col gap-2">
        <p className="font-medium text-sm">
          {t("aiPlatform.workspace.models")}
        </p>
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("aiPlatform.models.model")}</TableHead>
                <TableHead>{t("aiPlatform.workspace.capabilities")}</TableHead>
                <TableHead>{t("aiPlatform.workspace.price")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {status.models.map(
                ({ model, name, providerModel, capabilities, creditPrice }) => {
                  const defaults = defaultCapabilitiesOf(model)
                  return (
                    <TableRow key={model}>
                      <TableCell className="text-xs">
                        <span className="block font-medium">
                          {name ?? providerModel ?? model}
                        </span>
                        {name && (
                          <span className="font-mono text-muted-foreground">
                            {providerModel ?? model}
                          </span>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap gap-1">
                          {capabilities.map((capability) => (
                            <Badge
                              key={capability}
                              variant={
                                defaults.includes(capability)
                                  ? "default"
                                  : "secondary"
                              }
                            >
                              {t(`aiPlatform.capabilities.${capability}`)}
                            </Badge>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell className="text-sm">
                        {formatPrice(creditPrice)}
                      </TableCell>
                    </TableRow>
                  )
                },
              )}
            </TableBody>
          </Table>
        </div>
        <p className="text-muted-foreground text-xs">
          {t("aiPlatform.workspace.defaultHint")}
        </p>
      </div>
    </div>
  )
}
