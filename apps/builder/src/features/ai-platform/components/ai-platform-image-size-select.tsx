"use client"

import { aiPlatformImageSize } from "@chatbotx.io/flow-config"
import {
  SelectField,
  type SelectOption,
} from "@chatbotx.io/ui/components/form/select-field"
import { useTranslations } from "next-intl"
import { useMemo } from "react"

/**
 * Size of an AI Platform image step: provider-neutral (`auto`, `1:1`, `3:2`,
 * `2:3`), because the step runs on whichever provider the platform has active
 * and the worker maps the ratio to it.
 */
export function AiPlatformImageSizeSelect({ name }: { name: string }) {
  const t = useTranslations()
  const options = useMemo<SelectOption[]>(
    () => [
      {
        label: t("fields.size.options.auto"),
        value: aiPlatformImageSize.enum.auto,
      },
      {
        label: t("aiPlatform.flow.imageSize.square"),
        value: aiPlatformImageSize.enum["1:1"],
      },
      {
        label: t("aiPlatform.flow.imageSize.landscape"),
        value: aiPlatformImageSize.enum["3:2"],
      },
      {
        label: t("aiPlatform.flow.imageSize.portrait"),
        value: aiPlatformImageSize.enum["2:3"],
      },
    ],
    [t],
  )

  return (
    <SelectField
      description={t("aiPlatform.flow.imageSize.description")}
      label={t("fields.size.label")}
      name={name}
      options={options}
    />
  )
}
