"use client"

import { Card, CardContent } from "@chatbotx.io/ui/components/ui/card"
import { useTranslations } from "next-intl"
import { ADS_SOON_PAGES, type AdsSoonSlug } from "../lib/ads-soon-pages"

/** What an announced Ads page (named by the page header) will do: no date, no promise beyond the sentence. */
export function AdsSoonCard({ slug }: { slug: AdsSoonSlug }) {
  const t = useTranslations()
  const { descriptionKey, icon: Icon } = ADS_SOON_PAGES[slug]
  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-2 px-4 py-10 text-center">
        <span
          aria-hidden="true"
          className="mb-2 grid size-16 place-items-center rounded-2xl bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
        >
          <Icon className="size-8" />
        </span>
        <h2 className="font-semibold text-lg">{t("ads.nav.soon")}</h2>
        <p className="max-w-prose text-muted-foreground text-sm">
          {t(descriptionKey)}
        </p>
      </CardContent>
    </Card>
  )
}
