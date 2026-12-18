import { listSmsChannels } from "../lib/connect-twilio-sms"
import type { SmsChannelResource } from "../schema/resource"

/** Returns the public projection only: this feeds a client component, so rows must never carry `auth`. */
export const listIntegrationSmsChannels = async ({
  where,
}: {
  where: { workspaceId: string }
}): Promise<{ data: SmsChannelResource[] }> => ({
  data: await listSmsChannels(where.workspaceId),
})
