"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"

export function LoadError({ onRetry }: { onRetry: () => void }) {
  const t = useTranslations()
  return (
    <p className="flex flex-wrap items-center gap-2 text-destructive text-sm">
      {t("messages.errorLoadingData")}
      <Button onClick={onRetry} size="sm" type="button" variant="outline">
        {t("composer.retry")}
      </Button>
    </p>
  )
}
