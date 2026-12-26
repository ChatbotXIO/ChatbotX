"use client"

import {
  type HiddenFeature,
  hiddenFeatures as hideableFeatures,
} from "@chatbotx.io/database/partials"
import { zodResolver } from "@hookform/resolvers/zod"
import { useHookFormAction } from "@next-safe-action/adapter-react-hook-form/hooks"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { useWatch } from "react-hook-form"
import { toast } from "sonner"
import { PlatformHiddenListCard } from "./platform-hidden-list-card"
import { updatePlatformFeaturesSchema } from "./schema"
import {
  updatePlatformFeaturesAction,
  updateRootPlatformFeaturesAction,
} from "./update-platform-features.action"

const FEATURE_LABEL_KEYS = {
  ads: "ads.title",
  "ads.meta": "platformFeatures.metaAds",
  "ads.google": "googleAds.title",
  "ads.tiktok": "platformFeatures.tiktokAds",
} as const satisfies Record<HiddenFeature, string>

interface PlatformFeaturesSettingsProps {
  hiddenFeatures: HiddenFeature[]
  /** Features the platform already hides; only meaningful in `"tenant"` scope (a reseller narrows, never widens). */
  platformHiddenFeatures?: HiddenFeature[]
  /** `"tenant"`: a white-label owner for their own users. `"platform"`: the operator's ceiling for every tenant. */
  scope?: "tenant" | "platform"
}

export function PlatformFeaturesSettings({
  hiddenFeatures,
  platformHiddenFeatures = [],
  scope = "tenant",
}: PlatformFeaturesSettingsProps) {
  const t = useTranslations()
  const router = useRouter()
  const platformHiddenSet = new Set(platformHiddenFeatures)

  const { form, handleSubmitWithAction } = useHookFormAction(
    scope === "platform"
      ? updateRootPlatformFeaturesAction
      : updatePlatformFeaturesAction,
    zodResolver(updatePlatformFeaturesSchema),
    {
      actionProps: {
        onSuccess: () => {
          toast.success(
            t("messages.updatedSuccess", {
              feature: t("platformFeatures.title"),
            }),
          )
          router.refresh()
        },
        onError: ({ error }) => {
          if (error.serverError) {
            toast.error(error.serverError)
          }
        },
      },
      formProps: { defaultValues: { hiddenFeatures } },
    },
  )

  const selectedHidden =
    useWatch({ control: form.control, name: "hiddenFeatures" }) ?? []

  const toggleFeature = (feature: HiddenFeature, checked: boolean) => {
    form.setValue(
      "hiddenFeatures",
      checked
        ? [...selectedHidden, feature]
        : selectedHidden.filter((value) => value !== feature),
      { shouldDirty: true },
    )
  }

  return (
    <PlatformHiddenListCard
      description={t("platformFeatures.description")}
      hiddenByPlatformLabel={t("platformFeatures.hiddenByPlatform")}
      hint={t("platformFeatures.hint")}
      isSubmitting={form.formState.isSubmitting}
      items={hideableFeatures.options.map((feature) => {
        const forcedByPlatform =
          scope === "tenant" && platformHiddenSet.has(feature)
        return {
          checked: forcedByPlatform || selectedHidden.includes(feature),
          forcedByPlatform,
          id: `hide-feature-${feature}`,
          label: t(FEATURE_LABEL_KEYS[feature]),
          onCheckedChange: (checked) => toggleFeature(feature, checked),
        }
      })}
      onSubmit={handleSubmitWithAction}
      title={t("platformFeatures.title")}
    />
  )
}
