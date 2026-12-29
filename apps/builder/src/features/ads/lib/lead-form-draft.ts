import { STANDARD_LEAD_FORM_QUESTIONS } from "@chatbotx.io/integration-messenger/lead-form-questions"
import {
  type CreateLeadFormInput,
  createLeadFormInputSchema,
} from "../schema/lead-forms"

/** What a question can be added as: the standard ones and the person's own. */
export const LEAD_FORM_QUESTION_CHOICES = [
  ...STANDARD_LEAD_FORM_QUESTIONS,
  "CUSTOM",
] as const

export type DraftQuestion = {
  id: string
  type: (typeof LEAD_FORM_QUESTION_CHOICES)[number]
  label: string
  /** One answer per line; empty means a free-text question. */
  optionsText: string
}

export type LeadFormDraft = {
  integrationId: string
  name: string
  questions: DraftQuestion[]
  privacyUrl: string
  linkText: string
  thankYouTitle: string
  thankYouBody: string
}

let nextQuestionNumber = 0

export const newDraftQuestion = (
  type: DraftQuestion["type"],
): DraftQuestion => {
  nextQuestionNumber += 1
  return {
    id: `question-${nextQuestionNumber}`,
    type,
    label: "",
    optionsText: "",
  }
}

const NEW_LINE = /\r?\n/

/** The request for a draft, with the texts the person left empty filled from `defaults`; null while the draft is not valid. */
export const buildLeadFormInput = (
  draft: LeadFormDraft,
  defaults: { linkText: string; thankYouTitle: string },
): CreateLeadFormInput | null => {
  const parsed = createLeadFormInputSchema.safeParse({
    integrationId: draft.integrationId,
    name: draft.name,
    questions: draft.questions.map((question) => {
      if (question.type !== "CUSTOM") {
        return { type: question.type }
      }
      const options = question.optionsText
        .split(NEW_LINE)
        .map((option) => option.trim())
        .filter(Boolean)
      return {
        type: question.type,
        label: question.label,
        ...(options.length > 0 ? { options } : {}),
      }
    }),
    privacyPolicy: {
      url: draft.privacyUrl.trim(),
      linkText: draft.linkText.trim() || defaults.linkText,
    },
    thankYouPage: {
      title: draft.thankYouTitle.trim() || defaults.thankYouTitle,
      ...(draft.thankYouBody.trim() ? { body: draft.thankYouBody.trim() } : {}),
    },
  })
  return parsed.success ? parsed.data : null
}

/** The privacy policy link is the one thing Meta insists on that has no default. */
export const isLeadFormDraftReady = (draft: LeadFormDraft): boolean =>
  buildLeadFormInput(draft, { linkText: "x", thankYouTitle: "x" }) !== null
