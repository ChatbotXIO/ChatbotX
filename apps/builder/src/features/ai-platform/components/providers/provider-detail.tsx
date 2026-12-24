"use client"

import { aiProviderLabels } from "@chatbotx.io/ai/models"
import type { AiPlatformProviderConfig } from "@chatbotx.io/business/ai-platform"
import type { PlatformAiProvider } from "@chatbotx.io/database/partials"
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@chatbotx.io/ui/components/ui/alert"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { KeyRoundIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"
import { useState } from "react"
import type { AiPlatformScopeKind } from "../../schema/action"
import { ApiKeyDialog } from "./api-key-dialog"
import { DeleteKeyDialog } from "./delete-key-dialog"
import { ModelPricingTable, type ModelTableIssues } from "./model-pricing-table"
import { SwitchProviderDialog } from "./switch-provider-dialog"

/** Right column: the selected provider's key actions and its model table. */
export function ProviderDetail({
  scopeKind,
  config,
  runningProvider,
  markupBps,
  onIssuesChange,
}: {
  scopeKind: AiPlatformScopeKind
  config: AiPlatformProviderConfig
  runningProvider: PlatformAiProvider | undefined
  markupBps: number
  onIssuesChange: (issues: ModelTableIssues) => void
}) {
  const t = useTranslations()
  const format = useFormatter()
  const [draftVersion, setDraftVersion] = useState<string>()
  const providerKey = `${config.provider}:${draftVersion ?? config.modelsVersion}`
  const label = aiProviderLabels[config.provider]

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-lg">{label}</span>
          {config.isActive && <Badge>{t("aiPlatform.provider.active")}</Badge>}
          <Badge variant="outline">
            {config.hasKey
              ? t("aiPlatform.provider.keySaved")
              : t("aiPlatform.provider.noKey")}
          </Badge>
        </CardTitle>
        <CardDescription>
          {config.hasKey &&
            (config.isActive
              ? t("aiPlatform.provider.activeHint")
              : t("aiPlatform.provider.keyHidden"))}
          {config.hasKey && config.updatedAt && (
            <span className="block text-xs">
              {t("aiPlatform.provider.updatedOn", {
                date: format.dateTime(config.updatedAt, {
                  dateStyle: "medium",
                }),
              })}
            </span>
          )}
        </CardDescription>
        {config.hasKey && (
          <CardAction className="flex flex-wrap gap-2">
            {!config.isActive && (
              <SwitchProviderDialog
                provider={config.provider}
                runningProvider={runningProvider}
                scopeKind={scopeKind}
              />
            )}
            <ApiKeyDialog
              hasKey
              label={label}
              provider={config.provider}
              scopeKind={scopeKind}
              variant="outline"
            />
            <DeleteKeyDialog
              expectedVersion={config.keyVersion}
              isActive={config.isActive}
              key={config.keyVersion}
              provider={config.provider}
              scopeKind={scopeKind}
            />
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-3">
          {!config.hasKey && (
            <Alert>
              <KeyRoundIcon />
              <AlertTitle>
                {t("aiPlatform.provider.noKeyNoticeTitle", { provider: label })}
              </AlertTitle>
              <AlertDescription>
                <p>{t("aiPlatform.provider.noKeyNotice")}</p>
                <div className="mt-2">
                  <ApiKeyDialog
                    hasKey={false}
                    label={label}
                    provider={config.provider}
                    scopeKind={scopeKind}
                  />
                </div>
              </AlertDescription>
            </Alert>
          )}
          <ModelPricingTable
            entries={config.entries}
            expectedVersion={draftVersion ?? config.modelsVersion}
            isActive={config.isActive}
            key={providerKey}
            markupBps={markupBps}
            onDraftChange={setDraftVersion}
            onIssuesChange={onIssuesChange}
            pendingDisabledModels={config.pendingDisabledModels}
            provider={config.provider}
            savedDefaults={config.defaultModels}
            savedDisabledModels={config.disabledModels}
            savedModels={config.models}
            scopeKind={scopeKind}
          />
        </div>
      </CardContent>
    </Card>
  )
}
