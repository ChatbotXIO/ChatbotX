import {
  facebookLeadAdsLeadService,
  webhookRouteService,
} from "@chatbotx.io/business"
import { bringReceiptForward } from "@chatbotx.io/business/ads-lead/ingress"
import {
  buildLeadRoute,
  leadReceiptScopeMismatch,
} from "@chatbotx.io/business/ads-lead/receipt-scope"
import type { IntegrationType } from "@chatbotx.io/database/partials"
import type { IntegrationJobProcessLeadgen } from "@chatbotx.io/worker-config"
import { UnrecoverableError } from "bullmq"
import { integrationService } from "../../../services/integrations"

type LeadgenData = IntegrationJobProcessLeadgen["data"]
type ResolvedPage = Awaited<
  ReturnType<
    typeof integrationService.identifyInboxAndIntegrationAuthFromIdentifier
  >
>

/**
 * A stamped delivery must still be allowed to speak for the Page: the Page keeps its workspace
 * and integration, and the route that authenticated the delivery (its credential owner and app,
 * as stamped at ingress) still matches the Page's current app and owner. Otherwise the job
 * fails before anything is fetched or processed.
 */
export async function assertStampMatchesBinding(
  data: Pick<LeadgenData, "receiptScope">,
  page: ResolvedPage,
): Promise<void> {
  if (!data.receiptScope) {
    return
  }
  const binding = await webhookRouteService.resolveBinding({
    workspaceId: page.inbox.workspaceId,
    integrationId: page.integrationRow.id,
    auth: page.integrationRow.auth,
  })
  if (!binding || leadReceiptScopeMismatch(data.receiptScope, binding)) {
    throw new UnrecoverableError("lead_receipt_scope_mismatch")
  }
}

/**
 * Stores the delivery without processing it: a receipt when it carries a stamp, a quarantined
 * row when it does not (queued by older code, so nothing proves who accepted it; such a row is
 * never promoted from the job, only recovered under the current binding or discarded). A stored
 * receipt is brought forward on the intake queue.
 */
export const storeLeadgenReceipt = async (
  data: LeadgenData,
  page: ResolvedPage,
  onlyInReceiptsMode: boolean,
): Promise<boolean> => {
  const { stored, receiptId } = await facebookLeadAdsLeadService.acceptReceipt({
    workspaceId: page.inbox.workspaceId,
    leadgenId: data.leadgenId,
    formId: data.formId,
    adgroupId: data.adgroupId,
    route: buildLeadRoute(data),
    state: data.receiptScope ? "received" : "quarantined",
    onlyInReceiptsMode,
  })
  if (receiptId) {
    await bringReceiptForward(receiptId, page.inbox.workspaceId)
  }
  return stored
}

/**
 * Before the blocked-owner guard: in receipts mode a leadgen delivery becomes a durable
 * receipt (for a blocked owner, or with no matching automation, too) and the job ends.
 * Returns false in legacy mode, where the first processor runs as before.
 */
export async function acceptLeadgenReceipt(
  data: LeadgenData,
): Promise<boolean> {
  if ((await facebookLeadAdsLeadService.readRolloutMode()) !== "receipts") {
    return false
  }
  const page =
    await integrationService.identifyInboxAndIntegrationAuthFromIdentifier(
      data.integrationType as IntegrationType,
      data.integrationIdentifier,
    )
  await assertStampMatchesBinding(data, page)
  return await storeLeadgenReceipt(data, page, true)
}
