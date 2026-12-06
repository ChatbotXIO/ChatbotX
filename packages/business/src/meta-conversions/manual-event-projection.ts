import { metaCapiStatusValues } from "@chatbotx.io/database/schema"
import type {
  ConversionEventModel,
  InboxModel,
  MetaCapiEventModel,
} from "@chatbotx.io/database/types"
import type { MetaCapiChannel } from "@chatbotx.io/utils/meta-capi"
import { deriveMetaCapiFailureReason } from "../conversions/failure"
import { ChatbotXException } from "../errors"
import {
  type MetaCapiManualErrorKey,
  metaCapiManualErrors,
} from "./error-table"
import type { MetaCapiFailureReason } from "./failure-reason"
import type { MetaConversionsIntegration } from "./schema"

// What a manual event reads as, and the error a manual send raises: shared by the
// send, its replay and the reads, so none of them imports another.

export const manualError = (key: MetaCapiManualErrorKey): ChatbotXException => {
  const { code, status, message } = metaCapiManualErrors[key]
  return new ChatbotXException(message, code, status)
}

/** The only fields of a stored event a caller may see. */
export type ManualEventStatus = {
  id: string
  eventName: string
  status: MetaCapiEventModel["capiStatus"]
  orderId: string | null
  failureReason: MetaCapiFailureReason | null
  createdAt: Date
  sentAt: Date | null
}

/** A manual send's outcome: the final status, or the stored one for a replayed key. */
export type ManualEventResult = ManualEventStatus & { duplicate: boolean }

export type SignalTarget = {
  channel: MetaCapiChannel
  integration: MetaConversionsIntegration
  inbox: InboxModel
}

export const projectEvent = (event: MetaCapiEventModel): ManualEventStatus => ({
  id: event.id,
  eventName: event.eventName,
  status: event.capiStatus,
  orderId: event.orderId ?? null,
  failureReason: deriveMetaCapiFailureReason(event),
  createdAt: event.createdAt,
  sentAt: event.capiSentAt,
})

/**
 * The same status a working row gives, from its history row (the working row is
 * pruned after the window). A skipped event keeps its raw status as its reason,
 * and `createdAt` is the one the history row copied from the working row. Null for a status a terminal row never has.
 */
export const projectArchivedEvent = (
  event: ConversionEventModel,
): ManualEventStatus | null => {
  const rawStatus =
    event.status === "skipped" ? event.statusReason : event.status
  const capiStatus = metaCapiStatusValues.find((status) => status === rawStatus)
  if (!capiStatus) {
    return null
  }

  return {
    id: event.originId,
    eventName: event.providerEventName,
    status: capiStatus,
    orderId: event.externalOrderId ?? null,
    failureReason: deriveMetaCapiFailureReason({
      capiStatus,
      capiError: event.errorCode,
    }),
    createdAt: event.originCreatedAt ?? event.occurredAt,
    sentAt: event.sentAt,
  }
}
