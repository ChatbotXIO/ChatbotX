import { adsConversionEventTypeConfig } from "@chatbotx.io/business/ads-conversion/event-type-config"
import type { AdsConversionEventType } from "@chatbotx.io/business/ads-conversion/schema"
import type {
  HashedCapiUserData,
  PurchaseContentItem,
} from "@chatbotx.io/utils/meta-capi"
import {
  classifyProviderFailure,
  type TransportFailure,
} from "@chatbotx.io/utils/transport-error"
import ky from "ky"
import { z } from "zod"
import { API_URL, DEFAULT_API_VERSION } from "../constants"
import {
  type ChannelErrorSource,
  parseOriginError,
  rescue,
  WhatsappException,
} from "../exception"
import { isRetryableHttpStatus } from "../lib/http-status"

const datasetIdResponseSchema = z.union([
  z.object({ id: z.string().trim().min(1) }),
  z.object({ dataset_id: z.string().trim().min(1) }),
  z.object({
    data: z.object({ id: z.string().trim().min(1) }),
  }),
  z.object({
    dataset: z.object({ id: z.string().trim().min(1) }),
  }),
])

const conversionEventsResponseSchema = z.object({}).passthrough()

export type ConversionEventInput = {
  eventType: AdsConversionEventType
  occurredAt: Date
  sourceEventId: string
  ctwaClid: string
  wabaId: string
  currency?: string | null
  value?: string | number | null
  // Set to "automatic_events" only for conversions surfaced by Meta's Automatic
  // Events API. Rule-detected conversions omit it — the canonical Conversions
  // API for Business Messaging payload has no messaging_outcome_data, and
  // claiming "automatic_events" for a self-detected event would be inaccurate.
  messagingOutcomeType?: "automatic_events"
  /** Hashed customer-info (plan #1) — merged into `user_data`. */
  userData?: HashedCapiUserData
  /** Limited Data Use (plan #3) — emits the fixed top-level LDU triple. */
  limitedDataUse?: boolean
  /** Purchase order id (plan #4) — `custom_data.order_id`. */
  orderId?: string | null
  /** Purchase line items (plan #4) — `custom_data.contents[]`. */
  contents?: PurchaseContentItem[] | null
}

type EnsureDatasetInput = {
  wabaId: string
  accessToken: string
  /**
   * Human-readable dataset name (e.g. `"Acme WABA Event Data"`). When omitted
   * or blank, Meta falls back to its default "unknown Event Data". The edge is
   * idempotent, so this only names the dataset on first creation.
   */
  datasetName?: string
  version?: string
}

type SendConversionEventInput = {
  datasetId: string
  accessToken: string
  version?: string
  event: ConversionEventInput
  /** Bounds the whole call (ms); the client default applies when omitted. */
  timeoutMs?: number
}

export class WhatsappConversionsApiException extends WhatsappException {
  readonly retryable: boolean

  constructor(source: ChannelErrorSource, retryable: boolean, origin: unknown) {
    super(
      source.message ?? "WhatsApp Conversions API call failed",
      source.httpStatusCode,
      source.code,
      source.subCode,
      source.type,
      origin,
    )
    this.retryable = retryable
  }
}

/** How a failed send relates to Meta having received it (see `classifyTransportFailure`). */
export const classifySendFailure = (error: unknown): TransportFailure =>
  classifyProviderFailure(error, WhatsappConversionsApiException)

async function conversionRescue<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await rescue(fn)
  } catch (error) {
    const origin =
      error instanceof WhatsappException
        ? (error.getOriginError() ?? error)
        : error
    const source = parseOriginError(origin)
    throw new WhatsappConversionsApiException(
      source,
      isRetryableHttpStatus(source.httpStatusCode),
      origin,
    )
  }
}

function readDatasetId(response: unknown): string {
  const parsed = datasetIdResponseSchema.parse(response)
  if ("id" in parsed) {
    return parsed.id
  }
  if ("dataset_id" in parsed) {
    return parsed.dataset_id
  }
  if ("data" in parsed) {
    return parsed.data.id
  }
  return parsed.dataset.id
}

export function ensureDataset({
  wabaId,
  accessToken,
  datasetName,
  version = DEFAULT_API_VERSION,
}: EnsureDatasetInput): Promise<string> {
  return conversionRescue(async () => {
    const trimmedName = datasetName?.trim()
    const response = await ky
      .post<unknown>(`${API_URL}/${version}/${wabaId}/dataset`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        ...(trimmedName ? { json: { dataset_name: trimmedName } } : {}),
      })
      .json()

    return readDatasetId(response)
  })
}

// Purchase `content_type`/`num_items`/`contents[]` (plan #4) — mirrors
// `integrations/meta-conversions/src/apis/events.ts`'s `buildContentsData`.
// `num_items` is the SUM of each line item's quantity, not the array length.
function buildContentsData(contents: PurchaseContentItem[]) {
  return {
    content_type: "product",
    num_items: contents.reduce((total, item) => total + item.quantity, 0),
    contents: contents.map((item) => ({
      id: item.id,
      quantity: item.quantity,
      item_price: item.itemPrice,
    })),
  }
}

function buildConversionEventPayload(event: ConversionEventInput) {
  const hasValue = event.value !== null && event.value !== undefined
  const hasContents = Boolean(event.contents && event.contents.length > 0)
  const customData =
    event.currency || hasValue || event.orderId || hasContents
      ? {
          custom_data: {
            ...(event.currency ? { currency: event.currency } : {}),
            ...(hasValue ? { value: Number(event.value) } : {}),
            ...(event.orderId ? { order_id: event.orderId } : {}),
            ...(hasContents && event.contents
              ? buildContentsData(event.contents)
              : {}),
          },
        }
      : {}

  const messagingOutcomeData = event.messagingOutcomeType
    ? { messaging_outcome_data: { outcome_type: event.messagingOutcomeType } }
    : {}

  // Limited Data Use (plan #3): a FIXED top-level triple, never arbitrary
  // caller-supplied processing options.
  const dataProcessingOptions = event.limitedDataUse
    ? {
        data_processing_options: ["LDU"] as const,
        data_processing_options_country: 0,
        data_processing_options_state: 0,
      }
    : {}

  return {
    event_name: adsConversionEventTypeConfig[event.eventType].metaEventName,
    event_time: Math.floor(event.occurredAt.getTime() / 1000),
    event_id: event.sourceEventId,
    action_source: "business_messaging",
    messaging_channel: "whatsapp",
    ...messagingOutcomeData,
    // Identity keys first, then hashed customer-info fields (plan #1) — no
    // key collisions between the two.
    user_data: {
      whatsapp_business_account_id: event.wabaId,
      ctwa_clid: event.ctwaClid,
      ...(event.userData ?? {}),
    },
    ...customData,
    ...dataProcessingOptions,
  }
}

export function sendConversionEvent({
  datasetId,
  accessToken,
  version = DEFAULT_API_VERSION,
  event,
  timeoutMs,
}: SendConversionEventInput): Promise<void> {
  return conversionRescue(async () => {
    const response = await ky
      .post<unknown>(`${API_URL}/${version}/${datasetId}/events`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        // `timeout` bounds the wait for the response head; the signal bounds the whole call, so a stalled body cannot outlive the deadline.
        ...(timeoutMs
          ? { timeout: timeoutMs, signal: AbortSignal.timeout(timeoutMs) }
          : {}),
        json: {
          data: [buildConversionEventPayload(event)],
          partner_agent: "ChatbotX",
        },
      })
      .json()

    conversionEventsResponseSchema.parse(response)
  })
}
