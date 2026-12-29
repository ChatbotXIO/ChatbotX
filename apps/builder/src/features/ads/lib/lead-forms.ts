import "server-only"

import { messengerIntegrationService } from "@chatbotx.io/business"
import { adsLeadException } from "@chatbotx.io/business/ads-lead/errors"
import {
  invalidateLeadForms,
  readCachedLeadForms,
} from "@chatbotx.io/business/ads-lead/lead-forms-cache"
import {
  adsLeadTestLeadIntentService,
  assertTestLeadsSupported,
} from "@chatbotx.io/business/ads-lead/test-lead-intent"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { LEGACY_LEAD_NETWORK } from "@chatbotx.io/database/partials"
import {
  archiveLeadForm,
  classifyLeadFormError,
  createLeadForm,
  createTestLead,
  deleteTestLead,
  getLeadForm,
  type LeadForm,
  type LeadFormDetail,
  listLeadForms,
  listTestLeads,
  type NewLeadFormQuestion,
  type TestLead,
} from "@chatbotx.io/integration-messenger/apis/leadgen-forms"
import type { MessengerAuthValue } from "@chatbotx.io/integration-messenger/schema"
import type { CreateLeadFormInput } from "../schema/lead-forms"

const HTTP_SERVER_ERROR = 500

type Page = {
  integrationId: string
  pageId: string
  pageName: string
  workspaceId: string
  token: string
  version: string
}

type PageRef = { workspaceId: string; integrationId: string }

const toPage = (row: {
  id: string
  pageId: string
  name: string
  workspaceId: string
  auth: unknown
}): Page => {
  const auth = row.auth as MessengerAuthValue
  return {
    integrationId: row.id,
    pageId: row.pageId,
    pageName: row.name,
    workspaceId: row.workspaceId,
    token: auth.tokens.accessToken,
    version: auth.metadata.version,
  }
}

const resolvePage = async (input: PageRef): Promise<Page> => {
  const row = await messengerIntegrationService.findByIdForWorkspace({
    id: input.integrationId,
    workspaceId: input.workspaceId,
  })
  if (!row) {
    throw adsLeadException("formsPageNotFound")
  }
  return toPage(row)
}

/** Meta answered with a refusal (it has a Graph error code), as opposed to no answer at all (timeout, dropped connection, a server error). */
const isGraphRefusal = (error: unknown): boolean => {
  const source = error as { code?: unknown; httpStatusCode?: unknown }
  return (
    Number.isFinite(Number(source.code)) &&
    Number(source.httpStatusCode) < HTTP_SERVER_ERROR
  )
}

const asSource = (error: unknown) =>
  error as Parameters<typeof classifyLeadFormError>[0]

/** Turns a Meta failure into the guided error of the public API; anything already guided passes through. */
const toLeadFormException = (error: unknown): ChatbotXException => {
  if (error instanceof ChatbotXException) {
    return error
  }
  const { kind, detail, link } = classifyLeadFormError(asSource(error))
  switch (kind) {
    case "permission":
      return adsLeadException("formsReconnect")
    case "termsNotAccepted": {
      const base = adsLeadException("formsTermsNotAccepted")
      return new ChatbotXException(
        `${base.message}: ${link}`,
        base.code,
        base.httpStatusCode,
      )
    }
    case "testLeadExists":
      return adsLeadException("testLeadExists")
    case "rateLimited":
      return adsLeadException("formsRateLimited")
    case "notFound":
      return adsLeadException("formNotFound")
    case "invalidInput": {
      const base = adsLeadException("formInvalid")
      return new ChatbotXException(
        detail ? `${base.message}: ${detail}` : base.message,
        base.code,
        base.httpStatusCode,
      )
    }
    default:
      return adsLeadException("formsUnavailable")
  }
}

const toIso = (value: string | undefined): string | null => {
  if (!value) {
    return null
  }
  const time = new Date(value)
  return Number.isNaN(time.getTime()) ? null : time.toISOString()
}

const toForm = (form: LeadForm) => ({
  id: form.id,
  name: form.name,
  status: form.status ?? null,
  locale: form.locale ?? null,
  createdAt: toIso(form.created_time),
  leadsCount: typeof form.leads_count === "number" ? form.leads_count : null,
  privacyPolicyUrl: form.privacy_policy_url ?? null,
  followUpActionUrl: form.follow_up_action_url ?? null,
})

const toFormDetail = (form: LeadFormDetail) => ({
  ...toForm(form),
  questions: (form.questions ?? []).map((question) => ({
    key: question.key,
    type: question.type,
    label: question.label ?? null,
    options: (question.options ?? []).map((option) => option.value),
  })),
})

const toTestLead = (lead: TestLead) => ({
  id: lead.id,
  createdAt: toIso(lead.created_time),
})

const readForms = async (page: Page, forceRefresh?: boolean) => {
  try {
    const forms = await readCachedLeadForms({
      workspaceId: page.workspaceId,
      integrationId: page.integrationId,
      entry: "list",
      forceRefresh,
      fetch: () => listLeadForms(page.pageId, page.token, page.version),
    })
    return forms.map(toForm)
  } catch (error) {
    throw toLeadFormException(error)
  }
}

const toNewQuestions = (
  questions: CreateLeadFormInput["questions"],
): NewLeadFormQuestion[] =>
  questions.map((question, index) => {
    const key = `question${index + 1}`
    return question.type === "CUSTOM"
      ? {
          type: "CUSTOM",
          key,
          label: question.label,
          options: question.options,
        }
      : { type: question.type, key }
  })

const sameName = (left: string, right: string): boolean =>
  left.trim().toLowerCase() === right.trim().toLowerCase()

/** The lead forms and test leads of the workspace's Pages, shared by the public API and the builder: the same calls, read live and kept a few minutes. */
export const leadForms = {
  async list(input: {
    workspaceId: string
    integrationId?: string
    refresh?: boolean
  }) {
    const rows = input.integrationId
      ? [
          await messengerIntegrationService.findByIdForWorkspace({
            id: input.integrationId,
            workspaceId: input.workspaceId,
          }),
        ]
      : await messengerIntegrationService.findByWorkspaceId(input.workspaceId)
    const pages = rows.filter((row) => row !== undefined).map(toPage)
    if (input.integrationId && pages.length === 0) {
      throw adsLeadException("formsPageNotFound")
    }
    return {
      pages: await Promise.all(
        pages.map(async (page) => {
          const base = {
            integrationId: page.integrationId,
            pageId: page.pageId,
            pageName: page.pageName,
          }
          try {
            return {
              ...base,
              forms: await readForms(page, input.refresh),
              error: null,
            }
          } catch (error) {
            const { code, message } = toLeadFormException(error)
            return { ...base, forms: [], error: { code, message } }
          }
        }),
      ),
    }
  },

  async get(input: PageRef & { formId: string }) {
    const page = await resolvePage(input)
    try {
      const form = await readCachedLeadForms({
        workspaceId: page.workspaceId,
        integrationId: page.integrationId,
        entry: `form:${input.formId}`,
        fetch: () => getLeadForm(input.formId, page.token, page.version),
      })
      return toFormDetail(form)
    } catch (error) {
      throw toLeadFormException(error)
    }
  },

  /**
   * Makes a form. Never retried: Meta is asked once, and an answer that never came back is reported
   * as unconfirmed (the form may exist). A form of the same name still active on the Page is refused
   * first, which also stops a second request after a lost answer from making a twin.
   */
  async create(input: { workspaceId: string; form: CreateLeadFormInput }) {
    const { integrationId, ...form } = input.form
    const page = await resolvePage({
      workspaceId: input.workspaceId,
      integrationId,
    })
    let existing: LeadForm[]
    try {
      existing = await listLeadForms(page.pageId, page.token, page.version)
    } catch (error) {
      throw toLeadFormException(error)
    }
    if (
      existing.some(
        (candidate) =>
          candidate.status !== "ARCHIVED" &&
          sameName(candidate.name, form.name),
      )
    ) {
      throw adsLeadException("formNameExists")
    }
    try {
      const created = await createLeadForm(page.pageId, page.token, {
        name: form.name,
        locale: form.locale,
        questions: toNewQuestions(form.questions),
        privacyPolicy: form.privacyPolicy,
        followUpActionUrl: form.followUpActionUrl,
        thankYouPage: form.thankYouPage,
      })
      return { id: created.id }
    } catch (error) {
      throw isGraphRefusal(error)
        ? toLeadFormException(error)
        : adsLeadException("formCreateUnconfirmed")
    } finally {
      await invalidateLeadForms(page)
    }
  },

  async archive(input: PageRef & { formId: string }) {
    const page = await resolvePage(input)
    try {
      return await archiveLeadForm(input.formId, page.token, page.version)
    } catch (error) {
      throw toLeadFormException(error)
    } finally {
      await invalidateLeadForms(page)
    }
  },

  /**
   * Makes the form's test lead. The intent is written before Meta is asked, so the webhook that may
   * arrive before the answer is still recognised as a test; a refusal removes it, an unanswered
   * request keeps it (the lead may exist).
   */
  async createTestLead(
    input: PageRef & { formId: string; userId?: string | null },
  ) {
    await assertTestLeadsSupported()
    const page = await resolvePage(input)
    const existing = await listTestLeads(
      input.formId,
      page.token,
      page.version,
    ).catch(() => [])
    if (existing.length > 0) {
      throw adsLeadException("testLeadExists")
    }
    const intentId = await adsLeadTestLeadIntentService.begin({
      workspaceId: input.workspaceId,
      network: LEGACY_LEAD_NETWORK,
      formId: input.formId,
      createdByUserId: input.userId,
    })
    let created: { id: string }
    try {
      created = await createTestLead(input.formId, page.token, page.version)
    } catch (error) {
      if (!isGraphRefusal(error)) {
        throw adsLeadException("formCreateUnconfirmed")
      }
      await adsLeadTestLeadIntentService.discard({
        id: intentId,
        workspaceId: input.workspaceId,
      })
      throw toLeadFormException(error)
    }
    await adsLeadTestLeadIntentService.resolve({
      id: intentId,
      workspaceId: input.workspaceId,
      leadgenId: created.id,
    })
    return { leadId: created.id }
  },

  async getTestLeads(input: PageRef & { formId: string }) {
    const page = await resolvePage(input)
    try {
      const tests = await listTestLeads(input.formId, page.token, page.version)
      return { testLeads: tests.map(toTestLead) }
    } catch (error) {
      throw toLeadFormException(error)
    }
  },

  /** Deletes a test lead of the form; any other lead (a real one) is refused. The intent stays, so a webhook still in flight is recognised. */
  async deleteTestLead(input: PageRef & { formId: string; leadId: string }) {
    const page = await resolvePage(input)
    const known = await adsLeadTestLeadIntentService.find({
      workspaceId: input.workspaceId,
      network: LEGACY_LEAD_NETWORK,
      leadgenId: input.leadId,
    })
    if (known?.formKey !== input.formId) {
      const tests = await listTestLeads(
        input.formId,
        page.token,
        page.version,
      ).catch((error: unknown) => {
        throw toLeadFormException(error)
      })
      if (!tests.some((test) => test.id === input.leadId)) {
        throw adsLeadException("testLeadNotFound")
      }
      // A test made elsewhere is remembered before it is deleted, so a receipt still queued for it
      // is finished as a test instead of being retried or taken for a real lead.
      const intentId = await adsLeadTestLeadIntentService.begin({
        workspaceId: input.workspaceId,
        network: LEGACY_LEAD_NETWORK,
        formId: input.formId,
      })
      await adsLeadTestLeadIntentService.resolve({
        id: intentId,
        workspaceId: input.workspaceId,
        leadgenId: input.leadId,
      })
    }
    try {
      return await deleteTestLead(input.leadId, page.token, page.version)
    } catch (error) {
      throw toLeadFormException(error)
    }
  },
}
