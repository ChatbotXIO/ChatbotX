"use client"

import type { AdAccountBlocker } from "@chatbotx.io/database/partials"
import { Alert, AlertTitle } from "@chatbotx.io/ui/components/ui/alert"
import { Button, buttonVariants } from "@chatbotx.io/ui/components/ui/button"
import { AlertTriangleIcon, ExternalLinkIcon, Loader2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import {
  ADS_BLOCKER_MESSAGE_KEYS,
  BILLING_BLOCKERS,
  META_BILLING_URL,
} from "../lib/ad-account-blocker"

type Props = {
  blocker: AdAccountBlocker
  onRecheck: () => void
  isRechecking: boolean
}

/** Why the ad account cannot run ads, before the seller fills a form Meta would refuse. */
export function AdAccountBlockerAlert({
  blocker,
  onRecheck,
  isRechecking,
}: Props) {
  const t = useTranslations()
  return (
    <Alert variant="warning">
      {/* Same layout as the Reconnect alert: the icon sits with the text, and the buttons drop below it when they do not fit. */}
      <div className="col-start-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-48 items-start gap-3">
          <AlertTriangleIcon className="size-4 shrink-0 translate-y-0.5" />
          <AlertTitle className="col-auto line-clamp-none min-h-0 min-w-0">
            {t(ADS_BLOCKER_MESSAGE_KEYS[blocker])}
          </AlertTitle>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {BILLING_BLOCKERS.has(blocker) && (
            <a
              className={buttonVariants({ size: "sm", variant: "outline" })}
              href={META_BILLING_URL}
              rel="noopener noreferrer"
              target="_blank"
            >
              <ExternalLinkIcon />
              {t("adsCampaign.accountBlocker.openBilling")}
            </a>
          )}
          <Button
            className="whitespace-nowrap"
            disabled={isRechecking}
            onClick={onRecheck}
            size="sm"
            type="button"
            variant="outline"
          >
            {isRechecking && <Loader2Icon className="animate-spin" />}
            {t("adsCampaign.accountBlocker.recheck")}
          </Button>
        </div>
      </div>
    </Alert>
  )
}
