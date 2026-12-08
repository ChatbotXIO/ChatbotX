import type {
  AdsConversionEventType,
  adsConversionEventModel,
} from "@chatbotx.io/database/schema"
import { ChatbotXException } from "../errors"
import type { IngestAutomaticAdsConversionEventInput } from "./schema"

const whatsappAutomaticEventTypeByName = {
  LeadSubmitted: "lead",
  Purchase: "purchase",
} satisfies Record<
  IngestAutomaticAdsConversionEventInput["payload"]["event_name"],
  AdsConversionEventType
>

function parseUnixTimestamp(timestamp: number | string): Date {
  const seconds =
    typeof timestamp === "number" ? timestamp : Number.parseFloat(timestamp)
  if (!Number.isFinite(seconds)) {
    throw new ChatbotXException("Invalid automatic conversion event timestamp")
  }

  return new Date(seconds * 1000)
}

export function mapWhatsappAutomaticEventPayload(
  input: IngestAutomaticAdsConversionEventInput,
): Omit<
  typeof adsConversionEventModel.$inferInsert,
  "id" | "contactInboxId" | "adId"
> {
  return {
    workspaceId: input.workspaceId,
    // Explicit even though the column defaults to "whatsapp" DB-side:
    // insertIgnoreDuplicate's conflict-target selection reads
    // `values.channel` at the JS layer and must never see it omitted.
    channel: "whatsapp",
    integrationWhatsappId: input.integrationWhatsappId,
    wabaId: input.wabaId,
    source: "automatic",
    eventType: whatsappAutomaticEventTypeByName[input.payload.event_name],
    ctwaClid: input.payload.ctwa_clid,
    currency: input.payload.custom_data?.currency ?? null,
    value:
      input.payload.custom_data?.value === undefined
        ? null
        : String(input.payload.custom_data.value),
    occurredAt: parseUnixTimestamp(input.payload.timestamp),
    sourceEventId: input.payload.id,
    capiStatus: "pending",
    capiSentAt: null,
  }
}
