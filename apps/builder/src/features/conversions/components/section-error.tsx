"use client"

import { Button } from "@chatbotx.io/ui/components/ui/button"
import { useTranslations } from "next-intl"

/** A card that failed to load: what failed and a Retry, so one broken read never blanks the page. */
export function SectionError({
  title,
  onRetry,
}: {
  title: string
  onRetry: () => void
}) {
  const t = useTranslations()
  return (
    <section
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-card p-4"
      role="alert"
    >
      <div className="flex flex-col gap-0.5">
        <h2 className="font-semibold">{title}</h2>
        <p className="text-muted-foreground text-sm">
          {t("conversions.error.loadFailed")}
        </p>
      </div>
      <Button onClick={onRetry} size="sm" type="button" variant="outline">
        {t("actions.retry")}
      </Button>
    </section>
  )
}
