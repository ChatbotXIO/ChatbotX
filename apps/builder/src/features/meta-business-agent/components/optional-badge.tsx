import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { useTranslations } from "next-intl"

/**
 * Marks a part of the setup that is not counted in "Essentials: x of 3". It
 * never means a safety step can be skipped (plan 8.2).
 */
export function OptionalBadge() {
  const t = useTranslations()
  return (
    <Badge className="font-normal" variant="outline">
      {t("metaBusinessAgent.optional")}
    </Badge>
  )
}
