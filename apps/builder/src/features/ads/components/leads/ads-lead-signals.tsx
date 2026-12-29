"use client"

import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { Button } from "@chatbotx.io/ui/components/ui/button"
import { Skeleton } from "@chatbotx.io/ui/components/ui/skeleton"
import Link from "next/link"
import { useFormatter, useTranslations } from "next-intl"
import {
  useLeadSignalMutations,
  useLeadSignals,
} from "../../hooks/use-lead-signals"
import {
  isShownSignalState,
  leadStatusDestinationsPath,
  SIGNAL_NEEDS_KEY,
  SIGNAL_REASON_KEY,
  SIGNAL_STATE_KEY,
} from "../../lib/lead-signal-view"
import { LEAD_NETWORK_KEY, LEAD_STATUS_KEY } from "../../lib/lead-view"
import type { AdsLeadDetail } from "./types"

const knownNetwork = (
  network: string,
): network is keyof typeof LEAD_NETWORK_KEY => network in LEAD_NETWORK_KEY

/**
 * What became of the lead's qualified and converted stages at the ad network: one row per stage
 * that has a signal, with its state, why it was not sent when it was not, and Retry for a failed
 * one. Says "not set up" (with where to set it up) instead of showing nothing, and nothing at
 * all for a lead that is not from a network.
 */
export function AdsLeadSignals({
  lead,
  workspaceId,
}: {
  lead: AdsLeadDetail
  workspaceId: string
}) {
  const t = useTranslations()
  const format = useFormatter()
  const query = useLeadSignals(workspaceId, lead.id)
  const mutations = useLeadSignalMutations(workspaceId)
  if (query.isPending) {
    return <Skeleton className="h-16" />
  }
  if (query.isError) {
    return null
  }
  const { items, setup } = query.data
  const signals = items.filter(({ state }) => isShownSignalState(state))
  if (!setup) {
    return lead.source === "conversation" ? (
      <p className="text-muted-foreground text-xs">
        {t("ads.leadSignals.sheet.conversationLead")}
      </p>
    ) : null
  }
  const network = knownNetwork(setup.network)
    ? t(LEAD_NETWORK_KEY[setup.network])
    : setup.network
  let body: React.ReactNode
  if (!setup.availability.available) {
    body = (
      <p className="text-muted-foreground text-sm">
        {t("ads.leadSignals.sheet.notAvailable", { network })}{" "}
        {t(SIGNAL_NEEDS_KEY[setup.availability.needs])}
      </p>
    )
  } else if (signals.length === 0 && setup.configuredStages.length === 0) {
    body = (
      <p className="text-muted-foreground text-sm">
        {t("ads.leadSignals.sheet.notSetUp")}{" "}
        <Link
          className="font-medium text-foreground underline"
          href={leadStatusDestinationsPath(workspaceId)}
        >
          {t("ads.leadSignals.sheet.openConversions")}
        </Link>
      </p>
    )
  } else {
    body = (
      <ul className="flex flex-col gap-2 text-sm">
        {signals.map((signal) => (
          <li className="flex flex-col gap-1" key={signal.id}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">
                {t(LEAD_STATUS_KEY[signal.stage])}
              </span>
              <Badge
                variant={signal.state === "failed" ? "destructive" : "outline"}
              >
                {isShownSignalState(signal.state)
                  ? t(SIGNAL_STATE_KEY[signal.state], { network })
                  : null}
              </Badge>
              {signal.sentAt ? (
                <span className="text-muted-foreground text-xs">
                  {format.dateTime(new Date(signal.sentAt), {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </span>
              ) : null}
            </div>
            {signal.reason ? (
              <p className="text-muted-foreground text-xs">
                {t(SIGNAL_REASON_KEY[signal.reason])}
              </p>
            ) : null}
            {signal.state === "failed" ? (
              <Button
                className="min-h-11 self-start sm:min-h-8"
                disabled={mutations.isRetrying}
                onClick={() => mutations.retry(signal.id)}
                size="sm"
                type="button"
                variant="outline"
              >
                {t("ads.leadSignals.sheet.retry")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    )
  }
  return (
    <section
      aria-labelledby={`${lead.id}-signals`}
      className="flex flex-col gap-2"
    >
      <h3 className="font-medium text-sm" id={`${lead.id}-signals`}>
        {t("ads.leadSignals.sheet.title")}
      </h3>
      {body}
    </section>
  )
}
