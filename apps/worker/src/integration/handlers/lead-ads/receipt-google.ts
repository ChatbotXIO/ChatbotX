import {
  contactService,
  facebookLeadAdsLeadService,
} from "@chatbotx.io/business"
import {
  findGoogleAnswer,
  type GoogleLeadAnswer,
} from "@chatbotx.io/business/ads-lead/google-lead-payload"
import { announceLeadReceived } from "@chatbotx.io/business/ads-lead/lead-events"
import {
  adsLeadReceiptService,
  type ReceiptLease,
} from "@chatbotx.io/business/ads-lead/receipt-processing"
import { GOOGLE_LEAD_NETWORK } from "@chatbotx.io/business/ads-lead/webhook-endpoint"

type Answers = Pick<GoogleLeadAnswer, "columnId" | "values">[]

/** Google's contact column ids, the person's own first (https://developers.google.com/google-ads/webhook/docs/implementation). */
const PHONE_COLUMNS = ["PHONE_NUMBER", "WORK_PHONE"] as const
const EMAIL_COLUMNS = ["EMAIL", "WORK_EMAIL"] as const

const firstAnswer = (answers: Answers, columns: readonly string[]) =>
  columns
    .map((column) => findGoogleAnswer(answers, column))
    .filter((value): value is string => value !== undefined)

/**
 * The existing contact of a Google lead: the one with its phone (any stored format), else the
 * one with its email. A lead never creates a contact: creating one would fix its marketing
 * consent, name and inbox without the seller deciding, so a lead with no match stays "no
 * contact" until the seller makes or links one.
 */
const findContactId = async (
  workspaceId: string,
  answers: Answers,
): Promise<string | null> => {
  for (const phoneNumber of firstAnswer(answers, PHONE_COLUMNS)) {
    const byPhone = await contactService.findByPhoneVariants({
      workspaceId,
      phoneNumber,
    })
    if (byPhone) {
      return byPhone.id
    }
  }
  for (const email of firstAnswer(answers, EMAIL_COLUMNS)) {
    const byEmail = await contactService.findByEmail({ workspaceId, email })
    if (byEmail) {
      return byEmail.id
    }
  }
  return null
}

/**
 * Processes a Google lead, which arrived whole: a test lead is only completed (no contact, no
 * trigger, no event); a real one is linked to the existing contact with its phone or email, the
 * `lead received` trigger is announced once, and the lead is completed.
 */
export const runGoogleReceipt = async (lease: ReceiptLease): Promise<void> => {
  if (lease.isTest) {
    await adsLeadReceiptService.complete(lease, { matchedAutomationId: null })
    return
  }
  let contactId = lease.contactId
  if (!contactId) {
    await adsLeadReceiptService.assertHeld(lease)
    const answers = (await adsLeadReceiptService.readAnswers(lease)) as Answers
    contactId = await findContactId(lease.workspaceId, answers)
    if (contactId) {
      const isLinked = await facebookLeadAdsLeadService.linkExistingContact({
        workspaceId: lease.workspaceId,
        network: GOOGLE_LEAD_NETWORK,
        leadgenId: lease.leadgenId,
        contactId,
        leadId: lease.id,
        processingToken: lease.token,
      })
      if (!isLinked) {
        await adsLeadReceiptService.markRetryable(lease, "contactGone")
        return
      }
    }
  }
  if (contactId && !lease.steps.triggerAnnouncedAt) {
    await adsLeadReceiptService.assertHeld(lease)
    await announceLeadReceived({
      workspaceId: lease.workspaceId,
      leadId: lease.id,
      contactId,
      network: GOOGLE_LEAD_NETWORK,
      adNetwork: GOOGLE_LEAD_NETWORK,
      adAccountId: lease.route?.integrationIdentifier ?? null,
      source: "form",
      formId: lease.formId,
      adId: await adsLeadReceiptService.readAdId(lease),
    })
    await adsLeadReceiptService.markStep(lease, "triggerAnnouncedAt")
  }
  await adsLeadReceiptService.complete(lease, { matchedAutomationId: null })
}
