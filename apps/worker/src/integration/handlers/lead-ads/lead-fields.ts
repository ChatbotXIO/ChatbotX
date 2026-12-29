import {
  contactCustomFieldService,
  contactService,
  facebookLeadAdsLeadService,
  isRichSystemContactField,
} from "@chatbotx.io/business"
import { genderTypes } from "@chatbotx.io/database/partials"
import {
  getLeadAdAttribution,
  getLeadgenFormName,
  type LeadAdAttribution,
  type LeadFieldDatum,
} from "@chatbotx.io/integration-messenger/apis/leadgen"
import { logger } from "../../../lib/logger"

type Gender = (typeof genderTypes.options)[number]

const PSID_RE = /^\d+$/

export const findValue = (
  fieldData: LeadFieldDatum[],
  name: string,
): string | undefined => fieldData.find((f) => f.name === name)?.values?.[0]

/**
 * Facebook click-to-Messenger lead forms carry an `inbox_url` like
 * `https://business.facebook.com/latest/<PSID>?nav_ref=...`. The last path
 * segment is the page-scoped id (PSID) used to resolve the contact.
 */
export const extractPsidFromInboxUrl = (
  inboxUrl: string,
): string | undefined => {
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
export async function resolveFormName(props: {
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

export async function recordAdAttribution(props: {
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

type ContactFieldInput = {
  workspaceId: string
  contactId: string
  target: string
  value: string
}

/** Writes one mapped answer to the contact; throws when it cannot (the receipt engine keeps the lead partial). */
export async function applyContactField(
  props: ContactFieldInput,
): Promise<void> {
  const { workspaceId, contactId, target, value } = props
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
}
