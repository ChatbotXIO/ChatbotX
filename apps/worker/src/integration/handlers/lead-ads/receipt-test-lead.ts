import type { ReceiptLease } from "@chatbotx.io/business/ads-lead/receipt-processing"
import { adsLeadTestLeadIntentService } from "@chatbotx.io/business/ads-lead/test-lead-intent"
import { LEGACY_LEAD_NETWORK } from "@chatbotx.io/database/partials"
import { getLeadAdAttribution } from "@chatbotx.io/integration-messenger/apis/leadgen"
import {
  classifyLeadFormError,
  listTestLeads,
} from "@chatbotx.io/integration-messenger/apis/leadgen-forms"
import type { MessengerAuthValue } from "@chatbotx.io/integration-messenger/schema"
import { logger } from "../../../lib/logger"

/** Meta reports a lead without an ad as no id, or the id 0. */
const hasAdId = (adId: string | null | undefined): boolean =>
  Boolean(adId) && adId !== "0"

/**
 * What our own records say about a lead, before it is read from Meta: a test lead we asked for is
 * known by the intent written before the create request (and stays known after the lead is
 * deleted at Meta), and a webhook that beats the create answer waits for it. A lead with an ad in
 * its webhook is never held back.
 */
export const classifyMetaTestLeadByIntent = (props: {
  lease: ReceiptLease
  formId: string | null
}) =>
  adsLeadTestLeadIntentService.classify({
    workspaceId: props.lease.workspaceId,
    network: LEGACY_LEAD_NETWORK,
    leadgenId: props.lease.leadgenId,
    formId: props.formId,
    hasAd: hasAdId(props.lease.adgroupId),
  })

/**
 * A lead we have no record of: a test made elsewhere (the Lead Ads Testing Tool) is a lead with no
 * ad that appears on its form's test-lead list. A receipt without an ad in its webhook (recovered
 * ones have none) has its ad read first, so a real ad lead never costs the list read. A throttled,
 * failing or refused read waits (a lead is never taken for a real one while it cannot be told);
 * only a read the edge does not support at all counts as production.
 */
export const verifyMetaTestLead = async (props: {
  lease: ReceiptLease
  formId: string | null
  auth: MessengerAuthValue
}): Promise<"test" | "production"> => {
  const { lease, formId, auth } = props
  if (hasAdId(lease.adgroupId) || !formId) {
    return "production"
  }
  const token = auth.tokens.accessToken
  const { version } = auth.metadata
  // Best effort: a read that fails leaves the form's test-lead list to decide.
  const attribution = await getLeadAdAttribution(
    lease.leadgenId,
    token,
    version,
    { withNames: false },
  ).catch(() => undefined)
  if (hasAdId(attribution?.ad_id)) {
    return "production"
  }
  try {
    const tests = await listTestLeads(formId, token, version)
    if (tests.some((test) => test.id === lease.leadgenId)) {
      return "test"
    }
    // The test lead may have been deleted (and remembered) while the list was being read.
    return (await classifyMetaTestLeadByIntent({ lease, formId })) === "test"
      ? "test"
      : "production"
  } catch (error) {
    const { kind } = classifyLeadFormError(
      error as Parameters<typeof classifyLeadFormError>[0],
    )
    if (kind === "unsupported") {
      logger.warn(
        { err: error, leadId: lease.id },
        "the form's test-lead list is not readable, keeping a lead without an ad as a real lead",
      )
      return "production"
    }
    throw error
  }
}
