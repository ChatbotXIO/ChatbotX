import { DEFAULT_API_VERSION } from "../constants"
import { type ChannelErrorSource, rescue } from "../exception"
import type { STANDARD_LEAD_FORM_QUESTIONS } from "../lead-form-questions"
import { facebookGraphClient } from "../lib/http-client"

/** What the form list shows of one lead form (the questions come only with a single read). */
export type LeadForm = {
  id: string
  name: string
  status?: string
  locale?: string
  created_time?: string
  leads_count?: number
  privacy_policy_url?: string
  follow_up_action_url?: string
}

export type LeadFormQuestion = {
  id?: string
  key: string
  label?: string
  type: string
  options?: { key?: string; value: string }[]
}

export type LeadFormDetail = LeadForm & { questions?: LeadFormQuestion[] }

export type NewLeadFormQuestion =
  | { type: (typeof STANDARD_LEAD_FORM_QUESTIONS)[number]; key: string }
  | { type: "CUSTOM"; key: string; label: string; options?: string[] }

export type NewLeadForm = {
  name: string
  locale?: string
  questions: NewLeadFormQuestion[]
  privacyPolicy: { url: string; linkText: string }
  followUpActionUrl?: string
  thankYouPage?: { title: string; body?: string }
}

const LIST_FIELDS =
  "id,name,status,locale,created_time,leads_count,privacy_policy_url,follow_up_action_url"
const PAGE_SIZE = "100"

type Paged<T> = {
  data?: T[]
  paging?: { cursors?: { after?: string }; next?: string }
}

/** Every form of a Page, newest first as Graph returns them, following the cursor to the end. */
export function listLeadForms(
  pageId: string,
  accessToken: string,
  version: string = DEFAULT_API_VERSION,
): Promise<LeadForm[]> {
  const endpoint = `${version}/${pageId}/leadgen_forms`
  return rescue(endpoint, async () => {
    const forms: LeadForm[] = []
    let after: string | undefined
    do {
      const res: Paged<LeadForm> = await facebookGraphClient.get(endpoint, {
        searchParams: {
          fields: LIST_FIELDS,
          limit: PAGE_SIZE,
          access_token: accessToken,
          ...(after ? { after } : {}),
        },
      })
      forms.push(...(res.data ?? []))
      after = res.paging?.next ? res.paging.cursors?.after : undefined
    } while (after)
    return forms
  })
}

/** One form with its questions. */
export function getLeadForm(
  formId: string,
  accessToken: string,
  version: string = DEFAULT_API_VERSION,
): Promise<LeadFormDetail> {
  const endpoint = `${version}/${formId}`
  return rescue(endpoint, () =>
    facebookGraphClient.get<LeadFormDetail>(endpoint, {
      searchParams: {
        fields: `${LIST_FIELDS},questions`,
        access_token: accessToken,
      },
    }),
  )
}

const THANK_YOU_BUTTON_NONE = "NONE"

/** The Graph body of a create: structured values are sent as JSON strings, as Meta's own examples do. */
export function buildCreateLeadFormBody(
  form: NewLeadForm,
): Record<string, string> {
  const questions = form.questions.map((question) =>
    question.type === "CUSTOM"
      ? {
          type: question.type,
          key: question.key,
          label: question.label,
          ...(question.options?.length
            ? {
                options: question.options.map((value, index) => ({
                  key: `option${index + 1}`,
                  value,
                })),
              }
            : {}),
        }
      : { type: question.type, key: question.key },
  )
  return {
    name: form.name,
    questions: JSON.stringify(questions),
    privacy_policy: JSON.stringify({
      url: form.privacyPolicy.url,
      link_text: form.privacyPolicy.linkText,
    }),
    ...(form.locale ? { locale: form.locale } : {}),
    ...(form.followUpActionUrl
      ? { follow_up_action_url: form.followUpActionUrl }
      : {}),
    ...(form.thankYouPage
      ? {
          thank_you_page: JSON.stringify({
            title: form.thankYouPage.title,
            ...(form.thankYouPage.body ? { body: form.thankYouPage.body } : {}),
            button_type: THANK_YOU_BUTTON_NONE,
          }),
        }
      : {}),
  }
}

/**
 * Creates a lead form. Never retried by the client: a create that timed out may have been made, and
 * a second request would make a second form.
 */
export function createLeadForm(
  pageId: string,
  accessToken: string,
  form: NewLeadForm,
  version: string = DEFAULT_API_VERSION,
): Promise<{ id: string }> {
  const endpoint = `${version}/${pageId}/leadgen_forms`
  return rescue(endpoint, () =>
    facebookGraphClient.post<{ id: string }>(endpoint, {
      retry: 0,
      json: { ...buildCreateLeadFormBody(form), access_token: accessToken },
    }),
  )
}

/**
 * Archives a form (deleting is not supported by Meta). Repeating it is harmless. An update of
 * the form node itself, `POST /{form_id}` with `status` (Graph reference "Lead Gen Data",
 * Updating), with the Page's token, so a form of another Page is refused by Meta.
 */
export function archiveLeadForm(
  formId: string,
  accessToken: string,
  version: string = DEFAULT_API_VERSION,
): Promise<{ success: boolean }> {
  const endpoint = `${version}/${formId}`
  return rescue(endpoint, () =>
    facebookGraphClient.post<{ success: boolean }>(endpoint, {
      json: { status: "ARCHIVED", access_token: accessToken },
    }),
  )
}

export type TestLead = {
  id: string
  created_time?: string
  field_data?: { name: string; values: string[] }[]
}

/** Makes the form's test lead (Meta allows one per form). Never retried: a repeat after a lost answer would only collide. */
export function createTestLead(
  formId: string,
  accessToken: string,
  version: string = DEFAULT_API_VERSION,
): Promise<{ id: string }> {
  const endpoint = `${version}/${formId}/test_leads`
  return rescue(endpoint, () =>
    facebookGraphClient.post<{ id: string }>(endpoint, {
      retry: 0,
      json: { access_token: accessToken },
    }),
  )
}

/** The form's test leads, from the form's `test_leads` edge. */
export function listTestLeads(
  formId: string,
  accessToken: string,
  version: string = DEFAULT_API_VERSION,
): Promise<TestLead[]> {
  const endpoint = `${version}/${formId}/test_leads`
  return rescue(endpoint, async () => {
    const res: Paged<TestLead> = await facebookGraphClient.get(endpoint, {
      searchParams: {
        fields: "id,created_time,field_data",
        access_token: accessToken,
      },
    })
    return res.data ?? []
  })
}

/** Deletes a test lead by its own id (only its owner can). */
export function deleteTestLead(
  leadId: string,
  accessToken: string,
  version: string = DEFAULT_API_VERSION,
): Promise<{ success: boolean }> {
  const endpoint = `${version}/${leadId}`
  return rescue(endpoint, () =>
    facebookGraphClient.delete<{ success: boolean }>(endpoint, {
      searchParams: { access_token: accessToken },
    }),
  )
}

export type LeadFormErrorKind =
  | "permission"
  | "termsNotAccepted"
  | "testLeadExists"
  | "rateLimited"
  | "invalidInput"
  | "notFound"
  | "unsupported"
  | "transient"
  | "unknown"

export type LeadFormError = {
  kind: LeadFormErrorKind
  /** Meta's own words, when it gave a user-facing message. */
  detail?: string
  /** A link inside Meta's message (the terms page), never one of ours. */
  link?: string
}

const GRAPH_PERMISSION_CODES = new Set([10, 190, 200, 283, 299])
const GRAPH_RATE_CODES = new Set([4, 17, 32, 613, 80_005])
const GRAPH_UNSUPPORTED_REQUEST_CODE = 100
const GRAPH_OBJECT_MISSING_CODE = 803
const UNSUPPORTED_MESSAGE =
  /unsupported (?:get|post|delete) request|does not support this/i
const GRAPH_NOT_FOUND_SUBCODE = 33
const SERVER_ERROR_FROM = 500
const URL_IN_MESSAGE = /https:\/\/[^\s)"']+/
const TERMS_MESSAGE = /terms|tos\b/i
const TEST_LEAD_EXISTS_MESSAGE = /test lead|already (?:exists|has)/i

/**
 * Sorts a Graph failure of a form call into what the customer can do about it. The Page-terms and
 * one-test-lead cases are recognised from Meta's message (no stable code is documented), so an
 * unrecognised message falls back to `unknown`, never to a wrong guidance.
 */
export function classifyLeadFormError(
  source: ChannelErrorSource,
): LeadFormError {
  const code = Number(source.code)
  const message = source.message ?? ""
  const link = URL_IN_MESSAGE.exec(message)?.[0]
  if (GRAPH_RATE_CODES.has(code)) {
    return { kind: "rateLimited" }
  }
  if (source.httpStatusCode >= SERVER_ERROR_FROM) {
    return { kind: "transient" }
  }
  if (code === GRAPH_UNSUPPORTED_REQUEST_CODE) {
    if (Number(source.subCode) === GRAPH_NOT_FOUND_SUBCODE) {
      return { kind: "notFound" }
    }
    if (UNSUPPORTED_MESSAGE.test(message)) {
      return { kind: "unsupported", detail: message }
    }
    if (TERMS_MESSAGE.test(message) && link) {
      return { kind: "termsNotAccepted", detail: message, link }
    }
    if (TEST_LEAD_EXISTS_MESSAGE.test(message)) {
      return { kind: "testLeadExists", detail: message }
    }
    return { kind: "invalidInput", detail: message }
  }
  if (code === GRAPH_OBJECT_MISSING_CODE) {
    return { kind: "notFound" }
  }
  if (GRAPH_PERMISSION_CODES.has(code)) {
    return TERMS_MESSAGE.test(message) && link
      ? { kind: "termsNotAccepted", detail: message, link }
      : { kind: "permission", detail: message }
  }
  return { kind: "unknown", detail: message }
}
