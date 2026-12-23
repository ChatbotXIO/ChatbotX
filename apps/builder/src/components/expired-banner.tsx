import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@chatbotx.io/ui/components/ui/alert"
import { buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { AlertTriangleIcon } from "lucide-react"
import { getTranslations } from "next-intl/server"
import type { BlockReason } from "@/lib/quota-metrics"

interface ExpiredBannerProps {
  blocked: boolean
  /** Why access is blocked; picks the banner copy. Defaults to the plan/trial message. */
  reason?: BlockReason | null
}

const BANNER_NAMESPACES = {
  status: "billing.trialExpired",
  pastDue: "billing.pastDue",
  mac: "billing.macLimitReached",
} as const satisfies Record<BlockReason, string>

export async function ExpiredBanner({ blocked, reason }: ExpiredBannerProps) {
  if (!blocked) {
    return null
  }

  const t = await getTranslations(BANNER_NAMESPACES[reason ?? "status"])

  return (
    <Alert className="border-amber-500/40 bg-amber-500/5" variant="warning">
      <AlertTriangleIcon />
      <AlertTitle>{t("bannerTitle")}</AlertTitle>
      <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p>{t("bannerDescription")}</p>
        {/* Plain anchor: the portal app serves both pages through a proxy. */}
        <a
          className={buttonVariants({ variant: "outline", size: "sm" })}
          href={reason === "pastDue" ? "/portal/billing" : "/portal/pricing"}
        >
          {t("bannerCta")}
        </a>
      </AlertDescription>
    </Alert>
  )
}
