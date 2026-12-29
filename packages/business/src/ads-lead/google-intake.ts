import { adsLeadWebhookEndpointRepository } from "@chatbotx.io/database/repositories/ads-lead/webhook-endpoint"
import { facebookLeadAdsLeadService } from "../facebook-lead-ads-automation/service"
import { ensureGoogleLeadFloor, ensureLeadSignalsFloor } from "./capability"
import {
  type GoogleLeadPayload,
  googleLeadAdKeys,
  googleLeadClickId,
  googleLeadSubmittedAt,
  normaliseGoogleAnswers,
} from "./google-lead-payload"
import { bringReceiptForward } from "./ingress"
import { GOOGLE_LEAD_NETWORK } from "./webhook-endpoint"

const GOOGLE_ADS_INTEGRATION_TYPE = "google-ads"

/** The receipt boundary is not on, so nothing would process what was stored: the caller answers 5xx and Google delivers again. */
export class GoogleLeadReceiptsOffError extends Error {
  constructor() {
    super("Lead receipts are not switched on")
    this.name = "GoogleLeadReceiptsOffError"
  }
}

/**
 * Stores one authenticated Google delivery as a receipt before Google is answered (the same
 * contract as the Meta ingress): the lead is deduplicated on Google's `lead_id`, a repeat is a
 * no-op, and a storage failure throws so the caller answers 5xx. A disconnected account still
 * stores: Google does not retry a refusal, and deleting the address is how intake is stopped.
 */
export const storeGoogleLead = async (input: {
  endpoint: {
    id: string
    workspaceId: string
    adAccountId: string
  }
  payload: GoogleLeadPayload
}): Promise<void> => {
  const { endpoint, payload } = input
  await ensureGoogleLeadFloor()
  const clickId = googleLeadClickId(payload)
  if (clickId) {
    // An older process would erase this lead without clearing the click id.
    await ensureLeadSignalsFloor()
  }
  const formId = payload.form_id ?? ""
  const isTest = payload.is_test === true
  const { stored, receiptId } = await facebookLeadAdsLeadService.acceptReceipt({
    workspaceId: endpoint.workspaceId,
    network: GOOGLE_LEAD_NETWORK,
    leadgenId: payload.lead_id,
    formId,
    adgroupId: payload.adgroup_id ?? null,
    route: {
      integrationType: GOOGLE_ADS_INTEGRATION_TYPE,
      integrationIdentifier: endpoint.adAccountId,
      pageId: endpoint.adAccountId,
      formId,
      endpointId: endpoint.id,
    },
    delivered: {
      answers: normaliseGoogleAnswers(payload.user_column_data),
      submittedAt: googleLeadSubmittedAt(payload),
      isTest,
      clickId,
      endpointId: endpoint.id,
      ...googleLeadAdKeys(payload),
    },
    state: "received",
    onlyInReceiptsMode: true,
  })
  if (!stored) {
    throw new GoogleLeadReceiptsOffError()
  }
  if (receiptId) {
    await bringReceiptForward(receiptId, endpoint.workspaceId)
  }
  // Only a note for the setup screen: it never fails a delivery that is already stored.
  await adsLeadWebhookEndpointRepository
    .markReceived({ id: endpoint.id, isTest })
    .catch(() => undefined)
}
