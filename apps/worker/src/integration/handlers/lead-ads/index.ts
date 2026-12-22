import {
  contactCustomFieldService,
  contactService,
  facebookLeadAdsAutomationService,
  facebookLeadAdsLeadService,
  isRichSystemContactField,
} from "@chatbotx.io/business"
import { logProviderError } from "@chatbotx.io/business/error-log"
import {
  contactSources,
  type FacebookLeadFieldMapping,
  FB_LEAD_STANDARD_FIELD_TARGET,
  genderTypes,
  type IntegrationType,
} from "@chatbotx.io/database/partials"
import {
  getLead,
  getLeadAdAttribution,
  getLeadgenFormName,
  type LeadAdAttribution,
  type LeadFieldDatum,
} from "@chatbotx.io/integration-messenger/apis/leadgen"
import type { MessengerAuthValue } from "@chatbotx.io/integration-messenger/schema"
import type { IncomingContact } from "@chatbotx.io/sdk"
import type { IntegrationJobProcessLeadgen } from "@chatbotx.io/worker-config"
import type { Job } from "bullmq"
import { isFinalAttempt } from "../../../lib/job-attempts"
import { logger } from "../../../lib/logger"
import { integrationService } from "../../../services/integrations"
import { detectContactAndConversation } from "../received-message"

type Gender = (typeof genderTypes.options)[number]

const PSID_RE = /^\d+$/

const findValue = (
  fieldData: LeadFieldDatum[],
  name: string,
): string | undefined => fieldData.find((f) => f.name === name)?.values?.[0]

/**
 * Facebook click-to-Messenger lead forms carry an `inbox_url` like
 * `https://business.facebook.com/latest/<PSID>?nav_ref=...`. The last path
 * segment is the page-scoped id (PSID) used to resolve the contact.
 */
const extractPsidFromInboxUrl = (inboxUrl: string): string | undefined => {
  try {
    const segments = new URL(inboxUrl).pathname.split("/").filter(Boolean)
    const last = segments.at(-1)
    return last && PSID_RE.test(last) ? last : undefined
  } catch {
    return
  }
}

/**
 * An all-forms automation has no form name of its own, so read it from the
 * page's forms. Best-effort: a failed lookup leaves the name empty rather than
 * failing a lead that was otherwise processed.
 */
async function resolveFormName(props: {
  pageId: string
  formId: string
  accessToken: string
  version: string
}): Promise<string | undefined> {
  try {
    const formName = await getLeadgenFormName(
      props.pageId,
      props.formId,
      props.accessToken,
      props.version,
    )
    if (!formName) {
      logger.info(
        { formId: props.formId },
        "processLeadgen: form not found among the page's forms",
      )
    }
    return formName
  } catch (err) {
    logger.warn(
      { err, formId: props.formId },
      "processLeadgen: failed to resolve form name",
    )
    return
  }
}

/**
 * Store the lead's ad, ad set and campaign for `{{last_ad_name}}`,
 * `{{last_campaign_name}}` and friends. Best-effort like `resolveFormName`:
 * the names need ad-account access the page token may lack, and a failed read
 * must not fail a lead whose answers were already applied. `ad_id` falls back
 * to the webhook's ad group, which Meta uses for the ad itself.
 */
async function fetchAdAttribution(props: {
  leadgenId: string
  accessToken: string
  version: string
}): Promise<LeadAdAttribution | undefined> {
  try {
    return await getLeadAdAttribution(
      props.leadgenId,
      props.accessToken,
      props.version,
      { withNames: true },
    )
  } catch (err) {
    logger.warn(
      { err, leadgenId: props.leadgenId },
      "processLeadgen: failed to read the lead's ad names, retrying ids only",
    )
  }
  // Graph denies the whole read when the token lacks ad-account access for
  // the names; the ids alone are readable with the page token.
  try {
    return await getLeadAdAttribution(
      props.leadgenId,
      props.accessToken,
      props.version,
      { withNames: false },
    )
  } catch (err) {
    logger.warn(
      { err, leadgenId: props.leadgenId },
      "processLeadgen: failed to read the lead's ad attribution",
    )
    return
  }
}

async function recordAdAttribution(props: {
  leadId: string
  leadgenId: string
  adgroupId?: string
  accessToken: string
  version: string
}): Promise<void> {
  const attribution = await fetchAdAttribution(props)
  try {
    await facebookLeadAdsLeadService.setAdAttribution({
      id: props.leadId,
      adId: attribution?.ad_id ?? props.adgroupId,
      adName: attribution?.ad_name,
      adsetId: attribution?.adset_id,
      adsetName: attribution?.adset_name,
      campaignId: attribution?.campaign_id,
      campaignName: attribution?.campaign_name,
    })
  } catch (err) {
    logger.warn(
      { err, leadgenId: props.leadgenId },
      "processLeadgen: failed to store the lead's ad attribution",
    )
  }
}

async function applyField(props: {
  workspaceId: string
  contactId: string
  target: string
  value: string
}): Promise<void> {
  const { workspaceId, contactId, target, value } = props
  try {
    if (target === "gender") {
      const normalized = value.trim().toLowerCase()
      if ((genderTypes.options as readonly string[]).includes(normalized)) {
        await contactService.update(
          { workspaceId, id: contactId },
          { gender: normalized as Gender },
        )
      }
      return
    }
    if (isRichSystemContactField(target)) {
      // A blank imported phone is absent data, never a clear.
      if ((target === "phone" || target === "phone_number") && !value.trim()) {
        return
      }
      await contactService.setRichSystemFieldByKey({
        workspaceId,
        contactId,
        fieldName: target,
        value,
        provenance: "customerProvided",
      })
      return
    }
    await contactCustomFieldService.setValueByKey({
      workspaceId,
      contactId,
      keyword: target,
      value,
    })
  } catch (error) {
    logger.warn(
      { error, target },
      "processLeadgen: failed to set contact field",
    )
  }
}

/**
 * Handle one Facebook `leadgen` webhook: resolve the page's Messenger inbox and
 * token, match a lead-ads automation for (workspace, page, form), fetch the
 * lead's answers, resolve the contact by PSID, write the mapped fields, and
 * bump the counter. Deduped by (automation, leadgen_id) so
 * re-delivered webhooks no-op; the claim is released again if the work fails so
 * the job retry can pick the lead back up.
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

  const { inbox, integrationRow } =
    await integrationService.identifyInboxAndIntegrationAuthFromIdentifier(
      integrationType as IntegrationType,
      integrationIdentifier,
    )

  const automation = await facebookLeadAdsAutomationService.findMatching({
    workspaceId: inbox.workspaceId,
    pageId: integrationIdentifier,
    formId,
  })
  if (!automation) {
    return
  }

  // Claim before any external work so Facebook webhook re-deliveries no-op.
  const claim = await facebookLeadAdsLeadService.claim({
    automationId: automation.id,
    leadgenId,
    formId,
    formName: automation.formName,
    adgroupId,
  })
  if (!claim) {
    return
  }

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
      return
    }

    leadPsid = psid

    const fullName = findValue(fieldData, "full_name")
    const incomingContact: IncomingContact = {
      sourceId: psid,
      firstName: fullName,
      displayName: fullName,
    }

    const { contact } = await detectContactAndConversation({
      incomingContact,
      inbox,
      integrationRow,
      source: contactSources.enum.ads,
    })

    await facebookLeadAdsLeadService.setContactId({
      id: claim.id,
      contactId: contact.id,
    })

    leadContactId = contact.id

    if (!automation.formName) {
      const formName = await resolveFormName({
        pageId: integrationIdentifier,
        formId,
        accessToken: auth.tokens.accessToken,
        version: auth.metadata.version,
      })
      if (formName) {
        await facebookLeadAdsLeadService.setFormName({
          id: claim.id,
          formName,
        })
      }
    }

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
      await applyField({
        workspaceId: inbox.workspaceId,
        contactId: contact.id,
        target: entry.target,
        value,
      })
    }

    await facebookLeadAdsAutomationService.incrementLeadsHandled(automation.id)
  } catch (error) {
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
  }
}
