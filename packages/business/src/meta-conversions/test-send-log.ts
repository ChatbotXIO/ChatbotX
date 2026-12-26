import { logger } from "../logger"
import type { MetaConversionsChannel } from "./schema"

/** What identifies one test send to Meta in the logs. */
export type CapiTestSendLogFields = {
  workspaceId: string
  integrationId: string
  channel: MetaConversionsChannel
  datasetId: string
  /** The `event_id` sent to Meta. */
  eventId: string
  eventName: string
  value?: string
  currency?: string
}

/**
 * Runs one test send and logs how it ended. A test send is stored nowhere in
 * ChatbotX, yet Meta counts it in the dataset's reports: these lines are how
 * support matches Meta's totals. A failure is logged too, with the event id,
 * since a timeout may still have reached Meta. The error itself is the
 * caller's to handle: it is not logged here, as Meta's message may echo
 * customer data.
 */
export async function withCapiTestSendLog<T>(
  fields: CapiTestSendLogFields,
  send: () => Promise<T>,
): Promise<T> {
  try {
    const result = await send()
    logger.info(fields, "Meta CAPI test event sent")
    return result
  } catch (error) {
    logger.warn(fields, "Meta CAPI test event failed")
    throw error
  }
}
