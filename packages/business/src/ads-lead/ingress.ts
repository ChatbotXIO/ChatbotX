import type { IntegrationJobProcessLeadgen } from "@chatbotx.io/worker-config"
import { enqueueAdsLeadIntake } from "@chatbotx.io/worker-config"
import { facebookLeadAdsLeadService } from "../facebook-lead-ads-automation/service"
import { logger } from "../logger"
import { buildLeadRoute } from "./receipt-scope"

const INTAKE_PUBLISH_TIMEOUT_MS = 2000

type LeadgenData = IntegrationJobProcessLeadgen["data"]

/**
 * Starts a stored receipt at once. The row is the durable copy and the scanner finds it
 * anyway, so a queue that is down costs latency, never the lead.
 */
export const bringReceiptForward = async (
  receiptId: string,
  workspaceId: string,
): Promise<void> => {
  try {
    // A queue that is down must not hold the vendor's answer: the add is given a moment.
    await Promise.race([
      enqueueAdsLeadIntake({ receiptId, workspaceId }),
      new Promise<void>((resolve) => {
        setTimeout(resolve, INTAKE_PUBLISH_TIMEOUT_MS).unref()
      }),
    ])
  } catch (err) {
    logger.warn({ err, receiptId }, "lead receipt intake job was not queued")
  }
}

/**
 * The receipt boundary of the lead webhook: in receipts mode the delivery is stored durably
 * (a receipt, or a quarantined row when nothing vouches for the route) before the vendor is
 * answered, then brought forward on the intake queue. `legacy` means the engine is not on
 * (or went off between the check and the insert) and the caller queues the delivery for the
 * first processor as before. A storage failure throws: the caller must answer 5xx so the
 * vendor redelivers, and what was already stored dedupes.
 */
export const acceptLeadgenAtIngress = async (input: {
  workspaceId: string
  data: LeadgenData
  state: "received" | "quarantined"
}): Promise<{ kind: "legacy" } | { kind: "stored" }> => {
  if ((await facebookLeadAdsLeadService.readRolloutMode()) !== "receipts") {
    return { kind: "legacy" }
  }
  const { stored, receiptId } = await facebookLeadAdsLeadService.acceptReceipt({
    workspaceId: input.workspaceId,
    leadgenId: input.data.leadgenId,
    formId: input.data.formId,
    adgroupId: input.data.adgroupId,
    route: buildLeadRoute(input.data),
    state: input.state,
    onlyInReceiptsMode: true,
  })
  if (!stored) {
    return { kind: "legacy" }
  }
  if (receiptId) {
    await bringReceiptForward(receiptId, input.workspaceId)
  }
  return { kind: "stored" }
}
