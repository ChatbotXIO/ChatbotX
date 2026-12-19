import { buildBrokerCallbackUrl } from "@/lib/oauth-broker"

/**
 * The origin Twilio is configured with. Stored on the Messaging Service row at
 * connect, so signatures are validated against URLs built from the same base.
 */
export const smsWebhookBaseUrlForConnect = (): string =>
  new URL(buildBrokerCallbackUrl("/")).origin
