import type { WebhookEchoDetector } from "@chatbotx.io/sdk"
import { TIKTOK_ECHO_EVENT } from "../schema"

/** Messages the business sent through the API, echoed back. */
export const tiktokWebhookEcho: WebhookEchoDetector = {
  markers: [TIKTOK_ECHO_EVENT],
  isEchoOnly: (payload) =>
    typeof payload === "object" &&
    payload !== null &&
    "event" in payload &&
    payload.event === TIKTOK_ECHO_EVENT,
}
