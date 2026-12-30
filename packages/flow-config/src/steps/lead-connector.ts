import { createId, zodBigintAsString } from "@chatbotx.io/utils"
import { parseJsonPath } from "@chatbotx.io/utils/json-path"
import { containsVariablePlaceholder } from "@chatbotx.io/utils/variables"
import { z } from "zod"
import {
  errorStateDefaultFn,
  errorStateSchema,
  successStateDefaultFn,
  successStateSchema,
} from "../states"
import { stepTypes } from "./step-action"

/**
 * The CRM contact and opportunity actions of the `leadConnector` step. Each
 * action is defined once, in {@link LEAD_CONNECTOR_ACTION_SPECS}: the schemas
 * here, the editor, the test request and the live run all read it.
 *
 * Every text field may hold `{{variables}}`, so a schema can only judge a
 * literal value. What a variable resolves to is checked at run time.
 */

export const leadConnectorActions = z.enum([
  "searchContacts",
  "searchDuplicateContact",
  "getContact",
  "createContact",
  "updateContact",
  "upsertContact",
  "deleteContact",
  "searchOpportunities",
  "getPipelines",
  "getOpportunity",
  "createOpportunity",
  "updateOpportunity",
  "upsertOpportunity",
  "deleteOpportunity",
  "updateOpportunityStatus",
])
export type LeadConnectorAction = z.infer<typeof leadConnectorActions>

export const leadConnectorOpportunityStatuses = z.enum([
  "open",
  "won",
  "lost",
  "abandoned",
])
export type LeadConnectorOpportunityStatus = z.infer<
  typeof leadConnectorOpportunityStatuses
>

/** A search may also ask for every status. */
export const leadConnectorSearchStatuses = z.enum([
  ...leadConnectorOpportunityStatuses.options,
  "all",
])

export const leadConnectorCalendarEventsOptions = z.enum([
  "default",
  "yes",
  "no",
])

export const LEAD_CONNECTOR_DEFAULT_LIMIT = 1
export const LEAD_CONNECTOR_MAX_LIMIT = 100
export const LEAD_CONNECTOR_JSON_PATH_MAX = 200
export const LEAD_CONNECTOR_FALLBACK_MAX = 5000

type TextFieldDefinition = {
  label: string
  description: string
  /** Judges a literal (not blank, no variable) value. */
  isValidLiteral?: (value: string, action: LeadConnectorAction) => boolean
  invalidMessage?: string
  defaultValue?: string
}

const WHOLE_NUMBER_PATTERN = /^\d+$/

const textFields = {
  query: { label: "Query", description: "Text to search for." },
  limit: {
    label: "Limit",
    description: `How many records to return, ${LEAD_CONNECTOR_DEFAULT_LIMIT} to ${LEAD_CONNECTOR_MAX_LIMIT}.`,
    isValidLiteral: (value) =>
      WHOLE_NUMBER_PATTERN.test(value) &&
      Number(value) >= 1 &&
      Number(value) <= LEAD_CONNECTOR_MAX_LIMIT,
    invalidMessage: `Limit must be a whole number from 1 to ${LEAD_CONNECTOR_MAX_LIMIT}`,
    defaultValue: String(LEAD_CONNECTOR_DEFAULT_LIMIT),
  },
  crmContactId: {
    label: "Contact id",
    description:
      "CRM contact id. Get it from the searchContacts or searchDuplicateContact action, or from the response of createContact or upsertContact.",
  },
  crmOpportunityId: {
    label: "Opportunity id",
    description:
      "CRM opportunity id. Get it from the searchOpportunities action, or from the response of createOpportunity or upsertOpportunity.",
  },
  crmPipelineId: {
    label: "Pipeline id",
    description: "CRM pipeline id. Get it from the getPipelines action.",
  },
  crmStageId: {
    label: "Pipeline stage id",
    description:
      "CRM pipeline stage id. Get it from the getPipelines action, under the pipeline it belongs to.",
  },
  crmUserId: {
    label: "Assigned to",
    description:
      "CRM user id. No action lists users: take it from `assignedTo` of an opportunity in a response, or have a person look it up in the CRM.",
  },
  crmCampaignId: {
    label: "Campaign id",
    description:
      "CRM campaign id. No action lists campaigns: have a person look it up in the CRM.",
  },
  status: {
    label: "Status",
    description:
      "Opportunity status: open, won, lost or abandoned. Searching also accepts all.",
    isValidLiteral: (value, action) =>
      (action === "searchOpportunities"
        ? leadConnectorSearchStatuses
        : leadConnectorOpportunityStatuses
      ).safeParse(value).success,
    invalidMessage:
      "Status must be open, won, lost or abandoned (all only when searching)",
  },
  firstName: { label: "First name", description: "Contact first name." },
  lastName: { label: "Last name", description: "Contact last name." },
  name: { label: "Name", description: "Contact or opportunity name." },
  email: { label: "Email", description: "Contact email address." },
  phone: { label: "Phone", description: "Contact phone number." },
  address1: { label: "Address", description: "Contact street address." },
  city: { label: "City", description: "Contact city." },
  state: { label: "State", description: "Contact state or region." },
  postalCode: { label: "Postal code", description: "Contact postal code." },
  country: { label: "Country", description: "Country." },
  website: { label: "Website", description: "Contact website." },
  tags: {
    label: "Tags",
    description:
      "Comma-separated tags. They are added to the contact's existing tags.",
  },
  customFields: {
    label: "Custom fields",
    description:
      'JSON array of { "id" or "key", "fieldValue" }, as text. May contain variables.',
  },
  monetaryValue: {
    label: "Monetary value",
    description: "Opportunity value, a number of 0 or more.",
    isValidLiteral: (value) =>
      Number.isFinite(Number(value)) && Number(value) >= 0,
    invalidMessage: "Monetary value must be a number of 0 or more",
  },
} satisfies Record<string, TextFieldDefinition>

type LeadConnectorTextFieldKey = keyof typeof textFields
export type LeadConnectorFieldKey =
  | LeadConnectorTextFieldKey
  | "getCalendarEvents"

export const LEAD_CONNECTOR_FIELD_KEYS = [
  ...Object.keys(textFields),
  "getCalendarEvents",
] as LeadConnectorFieldKey[]

/** The editor's name of each text field, as messages name it. */
export const LEAD_CONNECTOR_FIELD_LABELS = Object.fromEntries(
  Object.entries(textFields).map(([key, field]) => [key, field.label]),
) as Record<LeadConnectorTextFieldKey, string>

export type LeadConnectorFields = Partial<
  Record<LeadConnectorTextFieldKey, string>
> & {
  getCalendarEvents?: z.infer<typeof leadConnectorCalendarEventsOptions>
}

export type LeadConnectorActionSpec = {
  group: "contacts" | "opportunities"
  fields: LeadConnectorFieldKey[]
  required: LeadConnectorFieldKey[]
  requireOneOf?: LeadConnectorFieldKey[]
  effect: "read" | "write" | "delete"
}

const contactFields: LeadConnectorFieldKey[] = [
  "firstName",
  "lastName",
  "name",
  "email",
  "phone",
  "address1",
  "city",
  "state",
  "postalCode",
  "country",
  "website",
  "tags",
  "customFields",
]

export const LEAD_CONNECTOR_ACTION_SPECS: Record<
  LeadConnectorAction,
  LeadConnectorActionSpec
> = {
  searchContacts: {
    group: "contacts",
    fields: ["query", "limit"],
    required: ["query"],
    effect: "read",
  },
  searchDuplicateContact: {
    group: "contacts",
    fields: ["email", "phone"],
    required: [],
    requireOneOf: ["email", "phone"],
    effect: "read",
  },
  getContact: {
    group: "contacts",
    fields: ["crmContactId"],
    required: ["crmContactId"],
    effect: "read",
  },
  createContact: {
    group: "contacts",
    fields: contactFields,
    required: [],
    effect: "write",
  },
  updateContact: {
    group: "contacts",
    fields: ["crmContactId", ...contactFields],
    required: ["crmContactId"],
    effect: "write",
  },
  upsertContact: {
    group: "contacts",
    fields: contactFields,
    required: [],
    requireOneOf: ["email", "phone"],
    effect: "write",
  },
  deleteContact: {
    group: "contacts",
    fields: ["crmContactId"],
    required: ["crmContactId"],
    effect: "delete",
  },
  searchOpportunities: {
    group: "opportunities",
    fields: [
      "crmUserId",
      "crmContactId",
      "status",
      "crmPipelineId",
      "crmStageId",
      "query",
      "crmCampaignId",
      "country",
      "getCalendarEvents",
      "limit",
    ],
    required: [],
    effect: "read",
  },
  getPipelines: {
    group: "opportunities",
    fields: [],
    required: [],
    effect: "read",
  },
  getOpportunity: {
    group: "opportunities",
    fields: ["crmOpportunityId"],
    required: ["crmOpportunityId"],
    effect: "read",
  },
  createOpportunity: {
    group: "opportunities",
    fields: [
      "crmPipelineId",
      "name",
      "status",
      "crmUserId",
      "crmContactId",
      "crmStageId",
      "monetaryValue",
      "customFields",
    ],
    required: ["crmPipelineId", "name", "status"],
    effect: "write",
  },
  updateOpportunity: {
    group: "opportunities",
    fields: [
      "crmOpportunityId",
      "crmUserId",
      "status",
      "crmPipelineId",
      "crmStageId",
      "monetaryValue",
      "name",
      "customFields",
    ],
    required: ["crmOpportunityId"],
    effect: "write",
  },
  upsertOpportunity: {
    group: "opportunities",
    fields: [
      "crmPipelineId",
      "crmContactId",
      "crmUserId",
      "status",
      "crmStageId",
      "monetaryValue",
      "name",
      "customFields",
    ],
    required: ["crmPipelineId", "crmContactId"],
    effect: "write",
  },
  deleteOpportunity: {
    group: "opportunities",
    fields: ["crmOpportunityId"],
    required: ["crmOpportunityId"],
    effect: "delete",
  },
  updateOpportunityStatus: {
    group: "opportunities",
    fields: ["crmOpportunityId", "status"],
    required: ["crmOpportunityId", "status"],
    effect: "write",
  },
}

const textFieldSchema = (
  key: LeadConnectorTextFieldKey,
  action: LeadConnectorAction,
  required: boolean,
) => {
  const field: TextFieldDefinition = textFields[key]
  const requiredMessage = `${field.label} is required`
  const { isValidLiteral } = field

  let schema = z
    .string({
      error: (issue) =>
        issue.input === undefined
          ? requiredMessage
          : `${field.label} must be text`,
    })
    .trim()
  if (required) {
    schema = schema.min(1, requiredMessage)
  }
  if (isValidLiteral) {
    schema = schema.refine(
      (value) =>
        value === "" ||
        containsVariablePlaceholder(value) ||
        isValidLiteral(value, action),
      { message: field.invalidMessage },
    )
  }

  const described = schema.describe(field.description)
  if (required) {
    return described
  }
  return field.defaultValue === undefined
    ? described.optional()
    : described.default(field.defaultValue)
}

const fieldSchema = (
  key: LeadConnectorFieldKey,
  action: LeadConnectorAction,
): z.ZodType => {
  if (key === "getCalendarEvents") {
    return leadConnectorCalendarEventsOptions
      .optional()
      .describe("Whether to include calendar events.")
  }
  return textFieldSchema(
    key,
    action,
    LEAD_CONNECTOR_ACTION_SPECS[action].required.includes(key),
  )
}

const fieldsSchema = (action: LeadConnectorAction) => {
  const { fields, requireOneOf } = LEAD_CONNECTOR_ACTION_SPECS[action]
  const shape = Object.fromEntries(
    fields.map((key) => [key, fieldSchema(key, action)]),
  )

  return z
    .strictObject(shape)
    .superRefine((value, ctx) => {
      if (!requireOneOf || requireOneOf.some((key) => value[key])) {
        return
      }
      const labels = requireOneOf.map(
        (key) => textFields[key as LeadConnectorTextFieldKey].label,
      )
      for (const key of requireOneOf) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: `${labels.join(" or ")} is required`,
        })
      }
    })
    .prefault({}) as unknown as z.ZodType<
    LeadConnectorFields,
    LeadConnectorFields | undefined
  >
}

const requestVariant = (action: LeadConnectorAction) =>
  z.strictObject({
    action: z.literal(action).describe("Which CRM action to run."),
    fields: fieldsSchema(action).describe(
      "The action's field values. Text fields may hold `{{variables}}`.",
    ),
  })

export const leadConnectorRequestSchema = z.discriminatedUnion(
  "action",
  leadConnectorActions.options.map(requestVariant) as [
    ReturnType<typeof requestVariant>,
    ...ReturnType<typeof requestVariant>[],
  ],
)
export type LeadConnectorRequest = z.infer<typeof leadConnectorRequestSchema>

export const leadConnectorMappingSchema = z.object({
  jsonPath: z
    .string({ error: "JSON path is required" })
    .trim()
    .min(1, { error: "JSON path is required", abort: true })
    .max(LEAD_CONNECTOR_JSON_PATH_MAX)
    // The parser the live run and the editor use: a path it cannot read would
    // silently save the fallback every time.
    .refine((path) => parseJsonPath(path) !== null, "JSON path is not valid")
    .describe('Path of the value in the response, e.g. "contact.id".'),
  outputFieldId: z
    .string({ error: "Custom field is required" })
    .trim()
    .min(1, "Custom field is required")
    .describe("Custom field the value is saved to."),
  fallback: z
    .string()
    .max(LEAD_CONNECTOR_FALLBACK_MAX)
    .optional()
    .describe(
      "Saved when the value is missing or null. May contain variables.",
    ),
})
export type LeadConnectorMapping = z.infer<typeof leadConnectorMappingSchema>

export const leadConnectorStepSchema = z
  .object({
    id: zodBigintAsString().describe(
      "Step id (numeric string), unique within the flow.",
    ),
    stepType: z
      .literal(stepTypes.enum.leadConnector)
      .describe('Step type discriminator: "leadConnector".'),
    request: leadConnectorRequestSchema.describe(
      "The CRM action to run and its field values.",
    ),
    keysToRemove: z
      .string()
      .trim()
      .optional()
      .describe(
        "Comma-separated key names removed at any depth from the response. Search and get actions only.",
      ),
    mapping: z
      .array(leadConnectorMappingSchema)
      .describe("Response values to save to custom fields."),
    states: z.tuple([successStateSchema, errorStateSchema]),
  })
  .superRefine((step, ctx) => {
    const { effect } = LEAD_CONNECTOR_ACTION_SPECS[step.request.action]
    if (step.keysToRemove && effect !== "read") {
      ctx.addIssue({
        code: "custom",
        path: ["keysToRemove"],
        message: "Keys to remove applies to search and get actions only",
      })
    }
  })
export type LeadConnectorStepSchema = z.infer<typeof leadConnectorStepSchema>

export const leadConnectorStepDefaultFn = (): LeadConnectorStepSchema => ({
  id: createId(),
  stepType: stepTypes.enum.leadConnector,
  request: { action: "upsertContact", fields: {} },
  mapping: [],
  states: [successStateDefaultFn(), errorStateDefaultFn()],
})
