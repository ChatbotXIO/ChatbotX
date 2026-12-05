import { buildBrokerCallbackUrl } from "@/lib/oauth-broker"

/**
 * The origin Twilio is configured with. Stored on every connected number
 * (`auth.webhookBaseUrl`) at connect, and the webhook route's fallback when a
 * row has none, so signatures are validated against URLs built from the same
 * base.
 */
export const voiceWebhookBaseUrlForConnect = (): string =>
  new URL(buildBrokerCallbackUrl("/")).origin
