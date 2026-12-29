import {
  AdsLeadErasedError,
  facebookLeadAdsAutomationService,
  facebookLeadAdsLeadService,
} from "@chatbotx.io/business"
import { buildLeadRoute } from "@chatbotx.io/business/ads-lead/receipt-scope"
import { logProviderError } from "@chatbotx.io/business/error-log"
import {
  contactSources,
  type FacebookLeadFieldMapping,
  FB_LEAD_STANDARD_FIELD_TARGET,
  type IntegrationType,
  LEGACY_LEAD_NETWORK,
} from "@chatbotx.io/database/partials"
import { getLead } from "@chatbotx.io/integration-messenger/apis/leadgen"
import type { MessengerAuthValue } from "@chatbotx.io/integration-messenger/schema"
import type { IncomingContact } from "@chatbotx.io/sdk"
import type { IntegrationJobProcessLeadgen } from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import { isFinalAttempt } from "../../../lib/job-attempts"
import { logger } from "../../../lib/logger"
import { integrationService } from "../../../services/integrations"
import { detectContactAndConversation } from "../received-message"
import {
  applyContactField,
  extractPsidFromInboxUrl,
  findValue,
  recordAdAttribution,
  resolveFormName,
} from "./lead-fields"
import {
  LeadAttemptSupersededError,
  startLegacyAttempt,
} from "./legacy-attempt"
import { assertStampMatchesBinding, storeLeadgenReceipt } from "./receipt"

/** The first processor swallows a failed field write: the lead is still handled. */
async function applyField(
  props: Parameters<typeof applyContactField>[0],
): Promise<void> {
  try {
    await applyContactField(props)
  } catch (error) {
    logger.warn(
      { error, target: props.target },
      "processLeadgen: failed to set contact field",
    )
  }
}

/**
 * Handle one Facebook `leadgen` webhook: resolve the page's Messenger inbox and
 * token, match a lead-ads automation for (workspace, page, form), fetch the
 * lead's answers, resolve the contact by PSID, write the mapped fields, and
 * bump the counter. Deduped by the lead's identity so re-delivered webhooks no-op; the
 * claim is released again if the work fails so the job retry can pick the lead back up.
 * The attempt heartbeats its claim and stops when the receipt engine supersedes it.
 */
export async function processLeadgen(
  data: IntegrationJobProcessLeadgen["data"],
  job: Job,
): Promise<void> {
  const {
    integrationType,
    integrationIdentifier,
    leadgenId,
    formId,
    adgroupId,
  } = data

  const page =
    await integrationService.identifyInboxAndIntegrationAuthFromIdentifier(
      integrationType as IntegrationType,
      integrationIdentifier,
    )
  const { inbox, integrationRow } = page

  // A delivery queued by older code is stored quarantined and never processed from the job;
  // a stamped one must still match the Page's binding. Both before anything is fetched.
  if (!data.receiptScope) {
    await storeLeadgenReceipt(data, page, false)
    return
  }
  await assertStampMatchesBinding(data, page)

  const automation = await facebookLeadAdsAutomationService.findMatching({
    workspaceId: inbox.workspaceId,
    pageId: integrationIdentifier,
    formId,
  })
  if (!automation) {
    return
  }

  // Claim before any external work so Facebook webhook re-deliveries no-op. Decided in one
  // transaction with the rollout mode: in receipts mode the lead becomes a receipt instead,
  // and an erased lead is skipped.
  const claim = await facebookLeadAdsLeadService.claim({
    automationId: automation.id,
    workspaceId: inbox.workspaceId,
    leadgenId,
    formId,
    formName: automation.formName,
    adgroupId,
    route: buildLeadRoute(data),
  })
  if (claim.kind !== "claimed") {
    return
  }
  const attempt = startLegacyAttempt(claim.id)

  // Hoisted out of the `try` so the `catch` can attribute the Error Log row to
  // the lead: `psid` and `contact` are block-scoped below and the failure is
  // only reported once BullMQ's retries are spent, long after the block has
  // gone. Before this, the row carried no contact attribution at all.
  let leadPsid: string | undefined
  // Set once the contact exists and is linked to the claim, so a failure in
  // the field-mapping step that follows still resolves to a real
  // `Contact` in the builder table instead of only a raw PSID.
  let leadContactId: string | undefined

  try {
    const auth = integrationRow.auth as MessengerAuthValue
    const lead = await getLead(
      leadgenId,
      auth.tokens.accessToken,
      auth.metadata.version,
    )
    const fieldData = lead.field_data ?? []

    const inboxUrl = findValue(fieldData, "inbox_url")
    const psid = inboxUrl ? extractPsidFromInboxUrl(inboxUrl) : undefined
    if (!psid) {
      logger.info(
        { leadgenId },
        "processLeadgen: lead has no inbox_url/PSID, skipping",
      )
      await facebookLeadAdsLeadService.markAttemptDone({ id: claim.id })
      return
    }

    leadPsid = psid

    const fullName = findValue(fieldData, "full_name")
    const incomingContact: IncomingContact = {
      sourceId: psid,
      firstName: fullName,
      displayName: fullName,
    }

    const identity = {
      workspaceId: inbox.workspaceId,
      network: LEGACY_LEAD_NETWORK,
      leadgenId,
    }
    await attempt.assertCurrent()
    // A brand-new contact records its lead identity inside its own creation transaction: an
    // erased lead throws there, which rolls the contact, contact-inbox and conversation back
    // before anything is published.
    const { contact } = await detectContactAndConversation({
      incomingContact,
      inbox,
      integrationRow,
      source: contactSources.enum.ads,
      onNewContact: (tx, created) =>
        facebookLeadAdsLeadService.linkNewContact(
          { ...identity, contactId: created.contactId },
          tx,
        ),
    })

    // Contact row first, then identity lock (one transaction), also for a contact this attempt
    // just created: updating the lead row first and letting its foreign key reach for the
    // contact row would cross a concurrent deletion, which holds the contact and then scrubs
    // this lead.
    await attempt.assertCurrent()
    const isLinked = await facebookLeadAdsLeadService.linkExistingContact({
      ...identity,
      contactId: contact.id,
      leadId: claim.id,
    })
    if (!isLinked) {
      // The contact was deleted meanwhile; its deletion already handled the lead's identities.
      logger.info(
        { leadgenId },
        "processLeadgen: contact was deleted before the lead was linked, skipping",
      )
      await facebookLeadAdsLeadService.markAttemptDone({ id: claim.id })
      return
    }

    leadContactId = contact.id

    if (!automation.formName) {
      const formName = await resolveFormName({
        pageId: integrationIdentifier,
        formId,
        accessToken: auth.tokens.accessToken,
        version: auth.metadata.version,
      })
      if (formName) {
        await attempt.assertCurrent()
        await facebookLeadAdsLeadService.setFormName({
          id: claim.id,
          formName,
        })
      }
    }

    await attempt.assertCurrent()
    await recordAdAttribution({
      leadId: claim.id,
      leadgenId,
      adgroupId,
      accessToken: auth.tokens.accessToken,
      version: auth.metadata.version,
    })

    // Specific-form automations carry an explicit mapping; the "all forms"
    // automation auto-maps recognized standard fields.
    const mapping: FacebookLeadFieldMapping[] =
      automation.fieldMapping.length > 0
        ? automation.fieldMapping
        : fieldData
            .filter((f) => FB_LEAD_STANDARD_FIELD_TARGET[f.name])
            .map((f) => ({
              key: f.name,
              label: f.name,
              type: "",
              target: FB_LEAD_STANDARD_FIELD_TARGET[f.name] ?? null,
            }))

    for (const entry of mapping) {
      if (!entry.target || entry.key === "inbox_url") {
        continue
      }
      const value = findValue(fieldData, entry.key)
      if (value === undefined) {
        continue
      }
      await attempt.assertCurrent()
      await applyField({
        workspaceId: inbox.workspaceId,
        contactId: contact.id,
        target: entry.target,
        value,
      })
    }

    await attempt.assertCurrent()
    await facebookLeadAdsAutomationService.incrementLeadsHandled(automation.id)
    await facebookLeadAdsLeadService.markAttemptDone({ id: claim.id })
  } catch (error) {
    // The receipt engine took the lead over: it owns the row now, so stop without releasing it.
    if (error instanceof LeadAttemptSupersededError) {
      return
    }
    // An erased lead (its contact was deleted) is a final answer, not a failure to retry.
    if (error instanceof AdsLeadErasedError) {
      await facebookLeadAdsLeadService.markAttemptDone({ id: claim.id })
      return
    }
    // A failure after the receipt engine took the lead over is not this attempt's to retry.
    const isStillCurrent = await facebookLeadAdsLeadService
      .isAttemptCurrent({ id: claim.id })
      .catch(() => true)
    if (!isStillCurrent) {
      return
    }
    // Release the claim so the job retry can reprocess this lead — leaving it
    // in place would make every retry a no-op and drop the lead permanently.
    try {
      await facebookLeadAdsLeadService.release({ id: claim.id })
    } catch (releaseError) {
      logger.error(
        { error: releaseError, leadgenId },
        "processLeadgen: failed to release lead claim",
      )
    }
    // Lead Ads rides the `facebook-ads` provider — there is no separate
    // integration. Logged before the rethrow so BullMQ retry/dead-letter
    // behaviour is unchanged, and only once the retries are spent so one
    // logical failure does not write a row per attempt.
    if (isFinalAttempt(job)) {
      await logProviderError({
        provider: "facebook-ads",
        workspaceId: inbox.workspaceId,
        contactId: leadContactId,
        sourceId: leadPsid,
        error,
      })
    }
    throw error
  } finally {
    attempt.stop()
  }
}
