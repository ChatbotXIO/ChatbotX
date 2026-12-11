"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useId, useState } from "react"
import { toast } from "sonner"
import { SettingRow } from "@/components/setting-row"
import { useWorkspaceId } from "@/hooks/routing"
import { updateElevenLabsSettingsAction } from "./actions/update.action"
import type { IntegrationElevenLabsResource } from "./schema/resource"

/** The speech model new voice-overs use: fast and low cost, or more natural. */
export const ElevenLabsSettings = ({
  integration,
}: {
  integration: IntegrationElevenLabsResource
}) => {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const router = useRouter()
  const modelLabelId = useId()
  const [model, setModel] = useState(integration.model)
  const { execute, isPending } = useAction(
    updateElevenLabsSettingsAction.bind(null, workspaceId),
    {
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
      onSuccess: () => {
        toast.success(t("elevenlabs.settings.saved"))
        router.refresh()
      },
    },
  )

  return (
    <>
      <SettingRow
        description={t("elevenlabs.settings.modelHint")}
        label={t("elevenlabs.settings.modelLabel")}
      >
        <fieldset
          aria-labelledby={modelLabelId}
          className="flex flex-wrap gap-2"
        >
          <legend className="sr-only" id={modelLabelId}>
            {t("elevenlabs.settings.modelLabel")}
          </legend>
          {integration.models.map((choice) => (
            <Button
              aria-pressed={choice === model}
              key={choice}
              onClick={() => setModel(choice)}
              size="sm"
              type="button"
              variant={choice === model ? "default" : "outline"}
            >
              {t(`elevenlabs.settings.models.${choice}`)}
            </Button>
          ))}
        </fieldset>
      </SettingRow>
      <Button
        disabled={isPending || model === null || model === integration.model}
        onClick={() => {
          if (model) {
            execute({ model })
          }
        }}
        size="sm"
        type="button"
      >
        {t("elevenlabs.settings.save")}
      </Button>
    </>
  )
}
