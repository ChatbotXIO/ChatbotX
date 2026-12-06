import type { ConversionEventItem } from "@chatbotx.io/business"
import { useFormatter, useTranslations } from "next-intl"
import {
  destinationKindLabelKey,
  eventSourceDetail,
  eventSourceKind,
} from "../lib/event-display"

/** The customer of an event: the name, or who they are when there is none (an in-store sale, a removed contact). */
export function useCustomerLabels(item: ConversionEventItem) {
  const t = useTranslations()
  const { matchedAs, name } = item.customer
  const fallback =
    matchedAs === "inStore"
      ? t("conversions.events.inStoreCustomer")
      : t("conversions.events.customerRemoved")
  return {
    name: name ?? fallback,
    matched: matchedAs
      ? t(
          matchedAs === "chat"
            ? "conversions.events.matchedChat"
            : "conversions.events.matchedInStore",
        )
      : null,
  }
}

/** "Messenger Page · Shop A"; a destination that was deleted keeps its kind. */
export function useDestinationLabel(item: ConversionEventItem): string {
  const t = useTranslations()
  const kind = t(destinationKindLabelKey[item.destination.kind])
  return `${kind} · ${item.destination.name ?? t("conversions.events.destinationRemoved")}`
}

export function useSourceLabels(item: ConversionEventItem) {
  const t = useTranslations()
  const format = useFormatter()
  return {
    kind: eventSourceKind(t, item),
    detail: eventSourceDetail(t, format, item),
  }
}
