"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useId, useState } from "react"
import { toast } from "sonner"
import { SettingRow } from "@/components/setting-row"
import { optionChipClass } from "@/features/social-posts/lib/segment-styles"
import { useWorkspaceId } from "@/hooks/routing"
import { updateSeedanceSettingsAction } from "./actions/update.action"
import type { IntegrationSeedanceResource } from "./schema/resource"

/** The seller's defaults for new AI videos: resolution (among the connected model's) and the provider's watermark. A video may still ask for others. */
export const SeedanceSettings = ({
  integration,
}: {
  integration: IntegrationSeedanceResource
}) => {
  const t = useTranslations()
  const workspaceId = useWorkspaceId()
  const router = useRouter()
  const resolutionLabelId = useId()
  const [resolution, setResolution] = useState(integration.resolution)
  const [watermark, setWatermark] = useState(integration.watermark ?? false)
  const { execute, isPending } = useAction(
    updateSeedanceSettingsAction.bind(null, workspaceId),
    {
      onError: ({ error }) => {
        if (error.serverError) {
          toast.error(error.serverError)
        }
      },
      onSuccess: () => {
        toast.success(t("seedance.settings.saved"))
        router.refresh()
      },
    },
  )

  return (
    <>
      <SettingRow
        description={t("seedance.settings.resolutionHint")}
        label={t("seedance.settings.resolutionLabel")}
      >
        <fieldset
          aria-labelledby={resolutionLabelId}
          className="flex flex-wrap gap-2"
        >
          <legend className="sr-only" id={resolutionLabelId}>
            {t("seedance.settings.resolutionLabel")}
          </legend>
          {integration.resolutions.map((choice) => (
            <button
              aria-pressed={choice === resolution}
              className={optionChipClass(choice === resolution)}
              key={choice}
              onClick={() => setResolution(choice)}
              type="button"
            >
              {choice}
            </button>
          ))}
        </fieldset>
      </SettingRow>
      <SettingRow label={t("seedance.settings.watermarkLabel")}>
        <Switch
          aria-label={t("seedance.settings.watermarkLabel")}
          checked={watermark}
          onCheckedChange={setWatermark}
        />
      </SettingRow>
      <Button
        disabled={isPending || resolution === null}
        onClick={() => {
          if (resolution) {
            execute({ resolution, watermark })
          }
        }}
        size="sm"
        type="button"
      >
        {t("seedance.settings.save")}
      </Button>
    </>
  )
}
