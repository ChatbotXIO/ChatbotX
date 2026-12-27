"use client"

import type { NetworkChange } from "@chatbotx.io/business/ads-network-history/schema"
import { Badge } from "@chatbotx.io/ui/components/ui/badge"
import { useLocale, useTranslations } from "next-intl"

/** One change the network reports: what kind, on which object, when, by whom and with which tool; its origin is not known. */
export function AdsNetworkHistoryItem({
  event,
  isObjectShown,
}: {
  event: NetworkChange
  isObjectShown: boolean
}) {
  const t = useTranslations()
  const locale = useLocale()
  const when = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(event.occurredAt))
  const toolLabel =
    event.tool.name ??
    (event.tool.kind === "other"
      ? null
      : t(`ads.networkHistory.tool.${event.tool.kind}`))
  return (
    <li
      className="flex flex-col gap-1 border-b py-3 text-sm last:border-b-0"
      data-testid="network-history-item"
    >
      <span className="flex flex-wrap items-center gap-2 font-medium">
        {event.kinds.map((kind, index) => (
          <span
            key={kind}
            title={
              kind === "other" && event.vendorType
                ? t("ads.networkHistory.vendorType", { code: event.vendorType })
                : undefined
            }
          >
            {index > 0 ? ", " : ""}
            {t(`ads.networkHistory.kind.${kind}`)}
          </span>
        ))}
        <Badge variant="secondary">{t("ads.networkHistory.fromNetwork")}</Badge>
        {isObjectShown && (event.objectName ?? event.objectId) ? (
          <span className="font-normal text-muted-foreground">
            {" · "}
            {event.objectName ?? event.objectId}
          </span>
        ) : null}
      </span>
      <span className="text-muted-foreground text-xs">
        {[when, event.actor?.name, toolLabel].filter(Boolean).join(" · ")}
      </span>
      {event.possibleRelatedChangeIds.length > 0 ? (
        <span className="text-muted-foreground text-xs">
          {t("ads.networkHistory.possiblySame")}
        </span>
      ) : null}
    </li>
  )
}
