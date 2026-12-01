import type { WebhookEchoDetector } from "@chatbotx.io/sdk"
import { ZALO_OA_SEND_EVENT_PREFIX } from "../schema/webhook"

/** The OA's own sends echoed back as `oa_send_*` events. */
export const zaloWebhookEcho: WebhookEchoDetector = {
  markers: [ZALO_OA_SEND_EVENT_PREFIX],
  isEchoOnly: (payload) =>
    typeof payload === "object" &&
    payload !== null &&
    "event_name" in payload &&
    typeof payload.event_name === "string" &&
    payload.event_name.startsWith(ZALO_OA_SEND_EVENT_PREFIX),
}
