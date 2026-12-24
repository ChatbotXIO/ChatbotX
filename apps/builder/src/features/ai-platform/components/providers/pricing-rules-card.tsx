"use client"

import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@chatbotx.io/ui/components/ui/card"
import { useTranslations } from "next-intl"

const ruleKeys = [
  "aiPlatform.rules.noPriceNoUse",
  "aiPlatform.rules.needChat",
  "aiPlatform.rules.cachedTokens",
  "aiPlatform.rules.costOnly",
] as const

/** The pricing rules the server enforces, as a reminder next to the table. */
export function PricingRulesCard() {
  const t = useTranslations()
  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle>{t("aiPlatform.rules.title")}</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="list-disc space-y-1 ps-4 text-muted-foreground text-sm">
          {ruleKeys.map((key) => (
            <li key={key}>{t(key)}</li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}
