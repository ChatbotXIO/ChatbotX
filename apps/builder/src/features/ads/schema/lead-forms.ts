import {
  LEAD_FORM_LINK_TEXT_MAX,
  STANDARD_LEAD_FORM_QUESTIONS,
} from "@chatbotx.io/integration-messenger/lead-form-questions"
import { z } from "zod"

/** The lead forms of a Page and the test lead of a form: the shapes of the public procedures and their builder twins. */
/** A Meta object id: digits only, so it can never change the path of a Graph call. */
const metaIdSchema = z.string().regex(/^\d+$/)

const formIdSchema = metaIdSchema.describe(
  "The lead form id, from `ads.listLeadForms`",
)

const integrationIdSchema = z
  .string()
  .describe(
    "The connected Messenger/Facebook Page (its channel integration id, from `channels.list`); lead forms belong to a Page",
  )

export const leadFormSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z
    .string()
    .nullable()
    .describe("`ACTIVE`, `ARCHIVED`, `DELETED` or `DRAFT`, as Meta reports it"),
  locale: z.string().nullable(),
  createdAt: z.iso.datetime().nullable(),
  leadsCount: z
    .number()
    .int()
    .nullable()
    .describe(
      "Leads Meta counts on the form; null when Meta did not report it",
    ),
  privacyPolicyUrl: z.string().nullable(),
  followUpActionUrl: z.string().nullable(),
})

export const leadFormQuestionSchema = z.object({
  key: z.string(),
  type: z.string(),
  label: z.string().nullable(),
  options: z.array(z.string()),
})

export const leadFormDetailSchema = leadFormSchema.extend({
  questions: z.array(leadFormQuestionSchema),
})

export const listLeadFormsInputSchema = z.object({
  integrationId: integrationIdSchema
    .optional()
    .describe("Only this Page; omit for every connected Page"),
  refresh: z
    .boolean()
    .optional()
    .describe("Read from Meta now instead of the short-lived copy"),
})

const pageErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
})

export const listLeadFormsOutputSchema = z.object({
  pages: z.array(
    z.object({
      integrationId: z.string(),
      pageId: z.string(),
      pageName: z.string(),
      forms: z.array(leadFormSchema),
      error: pageErrorSchema
        .nullable()
        .describe(
          "Why this Page's forms could not be read (the other Pages are still listed); null when they were read",
        ),
    }),
  ),
})

export const getLeadFormInputSchema = z.object({
  integrationId: integrationIdSchema,
  formId: formIdSchema,
})

const standardQuestionSchema = z.object({
  type: z.enum(STANDARD_LEAD_FORM_QUESTIONS),
})

const customQuestionSchema = z.object({
  type: z.literal("CUSTOM"),
  label: z.string().trim().min(1).max(200),
  options: z
    .array(z.string().trim().min(1).max(200))
    .max(50)
    .optional()
    .describe("Makes the question a dropdown of these answers"),
})

export const createLeadFormInputSchema = z.object({
  integrationId: integrationIdSchema,
  name: z.string().trim().min(1).max(200).describe("The form name"),
  locale: z
    .string()
    .regex(/^[a-z]{2}_[A-Z]{2}$/)
    .optional()
    .describe(
      "Meta locale such as `en_US` or `vi_VN`, for the standard questions' wording",
    ),
  questions: z
    .array(
      z.discriminatedUnion("type", [
        standardQuestionSchema,
        customQuestionSchema,
      ]),
    )
    .min(1)
    .max(50)
    .describe("In the order they appear in the form"),
  privacyPolicy: z
    .object({
      url: z.url().max(2000),
      linkText: z.string().trim().min(1).max(LEAD_FORM_LINK_TEXT_MAX),
    })
    .describe("The privacy policy link every Meta lead form must show"),
  followUpActionUrl: z
    .url()
    .max(2000)
    .optional()
    .describe("Where the thank-you page sends people, when set"),
  thankYouPage: z
    .object({
      title: z.string().trim().min(1).max(200),
      body: z.string().trim().max(1000).optional(),
    })
    .optional()
    .describe("The message shown after the form is sent"),
})

export const createLeadFormOutputSchema = z.object({ id: z.string() })

export const archiveLeadFormOutputSchema = z.object({ success: z.boolean() })

export const leadFormTestLeadSchema = z.object({
  id: z.string(),
  createdAt: z.iso.datetime().nullable(),
})

export const createLeadFormTestLeadOutputSchema = z.object({
  leadId: metaIdSchema.describe(
    "The test lead id, from `ads.getLeadFormTestLead`",
  ),
})

export const getLeadFormTestLeadOutputSchema = z.object({
  testLeads: z.array(leadFormTestLeadSchema),
})

export const deleteLeadFormTestLeadInputSchema = getLeadFormInputSchema.extend({
  leadId: metaIdSchema.describe(
    "The test lead id, from `ads.getLeadFormTestLead`",
  ),
})

export const deleteLeadFormTestLeadOutputSchema = z.object({
  success: z.boolean(),
})

export type LeadFormDetail = z.infer<typeof leadFormDetailSchema>
export type CreateLeadFormInput = z.infer<typeof createLeadFormInputSchema>
