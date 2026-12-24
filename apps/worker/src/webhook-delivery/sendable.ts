import { webhookDeliveryService } from "@chatbotx.io/business"

/**
 * Whether a webhook's waiting rows may be woken now: it exists, is on, and its
 * pause (if any) is over.
 */
export const canSendToWebhook = async (input: {
  webhookId: string
  workspaceId: string
}): Promise<boolean> => {
  const state = await webhookDeliveryService.getWebhookState({
    id: input.webhookId,
    workspaceId: input.workspaceId,
  })
  return Boolean(
    state?.active &&
      !state.disabledAt &&
      !(state.pausedUntil && state.pausedUntil > new Date()),
  )
}
