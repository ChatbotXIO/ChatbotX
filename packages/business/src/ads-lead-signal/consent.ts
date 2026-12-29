import {
  consentTemplatesOf,
  type GoogleAdsConsentInput,
  type GoogleAdsConsentSetting,
  type GoogleAdsResolvedConsent,
  googleAdsConsentSettings,
  toConsentInput,
} from "../google-ads/consent"
import { googleAdsSettingsService } from "../google-ads-settings/service"

/**
 * Reads the workspace's consent templates (`{{variables}}`) against the lead's contact; null when
 * they cannot be read at all (the contact has no conversation to read them from). Provided by the
 * worker, which owns variable resolution.
 */
export type LeadConsentTemplateResolver = (input: {
  workspaceId: string
  contactId: string
  templates: Partial<Record<GoogleAdsConsentSetting, string>>
}) => Promise<GoogleAdsResolvedConsent | null>

export type LeadConsentOutcome =
  | { ok: true; consent: GoogleAdsConsentInput }
  | { ok: false }

/**
 * The consent a lead's conversion is uploaded with, from the workspace setting. Fails closed: an
 * unreadable setting, a variable source that cannot be resolved for this lead (no contact, no
 * resolver, an empty or unresolved field, a value that is not granted or denied) all refuse the
 * hand-off, so a conversion is never uploaded without the consent the workspace configured. Only
 * `notProvided` (the workspace chose to send no consent) and a fixed granted or denied pass as
 * they are. This is stricter than a flow step, which omits a setting whose contact field is empty:
 * a lead conversion has nobody at the keyboard to notice.
 */
export const resolveLeadGoogleConsent = async (input: {
  workspaceId: string
  contactId: string | null
  resolveTemplates: LeadConsentTemplateResolver | undefined
}): Promise<LeadConsentOutcome> => {
  const stored = await googleAdsSettingsService.getConsent(input.workspaceId)
  if (stored.status === "invalid") {
    return { ok: false }
  }
  const templates = consentTemplatesOf(stored.consent)
  const hasVariable = Object.keys(templates).length > 0
  if (hasVariable && !(input.contactId && input.resolveTemplates)) {
    return { ok: false }
  }
  const resolved =
    hasVariable && input.contactId && input.resolveTemplates
      ? await input.resolveTemplates({
          workspaceId: input.workspaceId,
          contactId: input.contactId,
          templates,
        })
      : {}
  if (!resolved) {
    return { ok: false }
  }
  const consent = toConsentInput(stored.consent, resolved)
  if (!consent.ok) {
    return { ok: false }
  }
  // A variable that came out empty or unresolved is omitted by the mapping; here that is a refusal.
  const hasOmittedVariable = googleAdsConsentSettings.some(
    (setting) =>
      consent.consent[setting].source === "variable" &&
      consent.consent[setting].status === null,
  )
  return hasOmittedVariable ? { ok: false } : consent
}
