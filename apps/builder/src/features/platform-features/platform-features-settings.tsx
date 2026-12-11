"use client"

import {
  type PlatformFeatureFlags,
  type PlatformFeatureKey,
  platformFeatureKeys,
} from "@chatbotx.io/database/partials"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { Label } from "@chatbotx.io/ui/components/ui/label"
import { Switch } from "@chatbotx.io/ui/components/ui/switch"
import { useTranslations } from "next-intl"
import { useAction } from "next-safe-action/hooks"
import { useState } from "react"
import { toast } from "sonner"
import { updatePlatformFeaturesAction } from "./update-platform-features.action"

export function PlatformFeaturesSettings({
  flags,
}: {
  flags: PlatformFeatureFlags
}) {
  const t = useTranslations("platformFeatures")
  const [current, setCurrent] = useState(flags)
  const update = useAction(updatePlatformFeaturesAction, {
    onSuccess: () => toast.success(t("saved")),
    onError: ({ error }) => {
      setCurrent(flags)
      toast.error(error.serverError ?? t("saveFailed"))
    },
  })

  const toggle = (key: PlatformFeatureKey, enabled: boolean) => {
    const next = { ...current, [key]: enabled }
    setCurrent(next)
    update.execute(next)
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col divide-y">
          {platformFeatureKeys.map((key) => (
            <li className="flex items-start gap-4 py-4" key={key}>
              <div className="flex flex-1 flex-col gap-1">
                <Label className="font-medium" htmlFor={`feature-${key}`}>
                  {t(`items.${key}.title`)}
                </Label>
                <p className="text-muted-foreground text-sm">
                  {t(`items.${key}.description`)}
                </p>
                <p className="text-muted-foreground text-xs">
                  {t(`items.${key}.requirement`)}
                </p>
              </div>
              <Switch
                checked={current[key]}
                disabled={update.isPending}
                id={`feature-${key}`}
                onCheckedChange={(value) => toggle(key, value === true)}
              />
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}
