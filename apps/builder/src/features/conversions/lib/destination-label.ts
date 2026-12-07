import type {
  ConversionDestinationItem,
  ConversionDestinationKind,
} from "@chatbotx.io/business"
import type { useTranslations } from "next-intl"
import { destinationKindOf } from "./destination-status"
import { destinationKindLabelKey } from "./event-display"

/** "Messenger Page · Shop A": the concrete kind, then the name. */
export function describeDestination(
  t: ReturnType<typeof useTranslations>,
  item: Pick<ConversionDestinationItem, "channel" | "name">,
): string {
  return `${t(destinationKindLabelKey[destinationKindOf(item)])} · ${item.name}`
}

/** The same line for a destination a list item names (`{ kind, name }`); a deleted one reads as removed. */
export function describeDestinationRef(
  t: ReturnType<typeof useTranslations>,
  ref: { kind: ConversionDestinationKind; name: string | null },
): string {
  return ref.name
    ? `${t(destinationKindLabelKey[ref.kind])} · ${ref.name}`
    : t("conversions.events.destinationRemoved")
}
