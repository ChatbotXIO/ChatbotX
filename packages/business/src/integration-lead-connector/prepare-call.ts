import {
  LEAD_CONNECTOR_ACTION_SPECS,
  LEAD_CONNECTOR_DEFAULT_LIMIT,
  LEAD_CONNECTOR_FIELD_LABELS,
  LEAD_CONNECTOR_MAX_LIMIT,
  type LeadConnectorAction,
  type LeadConnectorErrorDetails,
  type LeadConnectorFieldKey,
  type LeadConnectorRequest,
  leadConnectorOpportunityStatuses,
  leadConnectorSearchStatuses,
} from "@chatbotx.io/flow-config"
import type {
  CrmCall,
  CrmContactInput,
  CrmCustomField,
  CrmOpportunityStatus,
} from "@chatbotx.io/integration-leadconnector"
import { VARIABLE_PLACEHOLDER_SOURCE } from "@chatbotx.io/utils/variables"

/**
 * Turns a request's raw field texts into the CRM call to send. The live flow
 * and the test share it, so both send the same thing.
 */

/**
 * Fills in `{{variables}}` for one contact; an unknown or empty one must become
 * "". Declared here because `@chatbotx.io/variables` depends on this package.
 */
export type ResolveText = (
  text: string,
  /** `json` escapes each value for use inside a JSON string. */
  opts?: { json?: boolean },
) => Promise<string>

export type PreparedLeadConnectorCall =
  | { kind: "call"; call: CrmCall }
  | { kind: "nothingFound" }
  | {
      kind: "invalid"
      errorMessage: string
      errorDetails: LeadConnectorErrorDetails
    }

type TextKey = Exclude<LeadConnectorFieldKey, "getCalendarEvents">

/** `filled`: the author typed something. `text`: what it resolved to. */
type FieldValue = { filled: boolean; text: string }
type FieldValues = Partial<Record<TextKey, FieldValue>>

/** A search value that resolves to blank must not widen the search. */
const SEARCH_FILTERS: Partial<Record<LeadConnectorAction, TextKey[]>> = {
  searchContacts: ["query"],
  searchOpportunities: [
    "crmUserId",
    "crmContactId",
    "status",
    "crmPipelineId",
    "crmStageId",
    "query",
    "crmCampaignId",
    "country",
  ],
}

const MIN_CONTACT_QUERY_LENGTH = 3
const WHOLE_NUMBER_PATTERN = /^\d+$/
const PLACEHOLDER_AT_PATTERN = new RegExp(VARIABLE_PLACEHOLDER_SOURCE, "y")

/** `details` say the same as the message, for callers that translate it. */
class InvalidFieldError extends Error {
  readonly details: LeadConnectorErrorDetails

  constructor(message: string, details: LeadConnectorErrorDetails) {
    super(message)
    this.details = details
  }
}

const invalidCustomFields = () =>
  new InvalidFieldError(
    'Custom fields must be a JSON array of { "id" or "key", "fieldValue" }',
    { code: "customFieldsInvalid", fields: ["customFields"] },
  )

/**
 * Wraps each variable that stands outside a JSON string in quotes, so a value
 * can never change the JSON's structure.
 */
const quoteBareVariables = (text: string): string => {
  let result = ""
  let inString = false
  let escaped = false
  let index = 0
  while (index < text.length) {
    PLACEHOLDER_AT_PATTERN.lastIndex = index
    const token = PLACEHOLDER_AT_PATTERN.exec(text)?.[0]
    if (token) {
      // The backslash would pair with the value's own escaping.
      if (escaped) {
        throw invalidCustomFields()
      }
      result += inString ? token : `"${token}"`
      index += token.length
      continue
    }
    const char = text[index]
    if (escaped) {
      escaped = false
    } else if (inString && char === "\\") {
      escaped = true
    } else if (char === '"') {
      inString = !inString
    }
    result += char
    index += 1
  }
  return result
}

const resolveFields = async (
  request: LeadConnectorRequest,
  resolveText: ResolveText,
): Promise<FieldValues> => {
  const keys = LEAD_CONNECTOR_ACTION_SPECS[request.action].fields.filter(
    (key): key is TextKey => key !== "getCalendarEvents",
  )
  const entries = await Promise.all(
    keys.map(async (key): Promise<[TextKey, FieldValue]> => {
      const raw = request.fields[key] ?? ""
      if (!raw.trim()) {
        return [key, { filled: false, text: "" }]
      }
      const resolved =
        key === "customFields"
          ? await resolveText(quoteBareVariables(raw), { json: true })
          : await resolveText(raw)
      return [key, { filled: true, text: resolved.trim() }]
    }),
  )
  return Object.fromEntries(entries)
}

const withoutBlanks = <T extends Record<string, unknown>>(values: T): T =>
  Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== undefined),
  ) as T

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const trimmedString = (value: unknown): string | undefined =>
  typeof value === "string" ? value.trim() || undefined : undefined

const isBlankItem = (value: unknown): boolean =>
  value === null || (typeof value === "string" && !value.trim())

/** The value to send, without an array's blank items; undefined when blank. */
const toSentValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    const items = value.filter((item) => !isBlankItem(item))
    return items.length ? items : undefined
  }
  return isBlankItem(value) ? undefined : value
}

const OPPORTUNITY_KEY_PREFIX = "opportunity."

/**
 * The CRM shows an opportunity field's key with this prefix, but accepts a row
 * sent with it and then saves nothing. Contacts take both forms.
 */
const opportunityFieldKey = (key: string): string | undefined =>
  key.startsWith(OPPORTUNITY_KEY_PREFIX)
    ? trimmedString(key.slice(OPPORTUNITY_KEY_PREFIX.length))
    : key

/** One row, or nothing when its value is blank: the CRM would clear it. */
const toCustomField = (
  row: unknown,
  toKey: (key: string) => string | undefined,
): CrmCustomField[] => {
  if (!isRecord(row)) {
    throw invalidCustomFields()
  }
  const id = trimmedString(row.id)
  const typedKey = trimmedString(row.key)
  const key = typedKey && toKey(typedKey)
  const hasValue = "fieldValue" in row || "field_value" in row
  if (!((id || key) && hasValue)) {
    throw invalidCustomFields()
  }
  const fieldValue = toSentValue(
    "fieldValue" in row ? row.fieldValue : row.field_value,
  )
  return fieldValue === undefined
    ? []
    : [withoutBlanks({ id, key, fieldValue })]
}

const parseCustomFields = (
  text: string,
  toKey: (key: string) => string | undefined = (key) => key,
): CrmCustomField[] | undefined => {
  if (!text) {
    return
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // The parser's message repeats the resolved text.
    throw invalidCustomFields()
  }
  // The whole field was one variable, and it is blank.
  if (parsed === "") {
    return
  }
  if (!Array.isArray(parsed)) {
    throw invalidCustomFields()
  }
  const rows = parsed.flatMap((row) => toCustomField(row, toKey))
  return rows.length ? rows : undefined
}

const parseLimit = (text: string | undefined): number => {
  if (!text) {
    return LEAD_CONNECTOR_DEFAULT_LIMIT
  }
  const limit = Number(text)
  if (
    !WHOLE_NUMBER_PATTERN.test(text) ||
    limit < 1 ||
    limit > LEAD_CONNECTOR_MAX_LIMIT
  ) {
    throw new InvalidFieldError(
      `Limit must be a whole number from 1 to ${LEAD_CONNECTOR_MAX_LIMIT}`,
      {
        code: "limitInvalid",
        fields: ["limit"],
        min: 1,
        max: LEAD_CONNECTOR_MAX_LIMIT,
      },
    )
  }
  return limit
}

const parseStatus = (
  text: string | undefined,
): CrmOpportunityStatus | undefined => {
  if (!text) {
    return
  }
  const status = leadConnectorOpportunityStatuses.safeParse(text)
  if (!status.success) {
    throw new InvalidFieldError("Status must be open, won, lost or abandoned", {
      code: "statusInvalid",
      fields: ["status"],
      allowed: leadConnectorOpportunityStatuses.options,
    })
  }
  return status.data
}

const parseSearchStatus = (text: string | undefined) => {
  if (!text) {
    return
  }
  const status = leadConnectorSearchStatuses.safeParse(text)
  if (!status.success) {
    throw new InvalidFieldError(
      "Status must be open, won, lost, abandoned or all",
      {
        code: "statusInvalid",
        fields: ["status"],
        allowed: leadConnectorSearchStatuses.options,
      },
    )
  }
  return status.data
}

const parseMonetaryValue = (text: string | undefined): number | undefined => {
  if (!text) {
    return
  }
  const value = Number(text)
  if (!(Number.isFinite(value) && value >= 0)) {
    throw new InvalidFieldError(
      "Monetary value must be a number of 0 or more",
      { code: "monetaryValueInvalid", fields: ["monetaryValue"] },
    )
  }
  return value
}

const parseTags = (text: string | undefined): string[] | undefined => {
  const tags = (text ?? "")
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean)
  return tags.length ? tags : undefined
}

const searchedForBlank = (
  action: LeadConnectorAction,
  values: FieldValues,
): boolean => {
  if (action === "searchDuplicateContact") {
    const { email, phone } = values
    return Boolean(
      (email?.filled || phone?.filled) && !(email?.text || phone?.text),
    )
  }
  return (SEARCH_FILTERS[action] ?? []).some(
    (key) => values[key]?.filled && !values[key]?.text,
  )
}

const assertRequired = (action: LeadConnectorAction, values: FieldValues) => {
  const { required, requireOneOf } = LEAD_CONNECTOR_ACTION_SPECS[action]
  const isBlank = (key: LeadConnectorFieldKey) => !values[key as TextKey]?.text
  const label = (key: LeadConnectorFieldKey) =>
    LEAD_CONNECTOR_FIELD_LABELS[key as TextKey]
  const missing = required.find(isBlank)
  if (missing) {
    throw new InvalidFieldError(`${label(missing)} is required`, {
      code: "fieldRequired",
      fields: [missing],
    })
  }
  if (requireOneOf?.every(isBlank)) {
    throw new InvalidFieldError(
      `${requireOneOf.map(label).join(" or ")} is required`,
      { code: "oneFieldRequired", fields: requireOneOf },
    )
  }
}

const buildCall = (
  request: LeadConnectorRequest,
  values: FieldValues,
): CrmCall => {
  const text = (key: TextKey) => values[key]?.text || undefined
  /** For a field `assertRequired` has already checked. */
  const required = (key: TextKey) => values[key]?.text ?? ""

  const contact = (): CrmContactInput =>
    withoutBlanks({
      firstName: text("firstName"),
      lastName: text("lastName"),
      name: text("name"),
      email: text("email"),
      phone: text("phone"),
      address1: text("address1"),
      city: text("city"),
      state: text("state"),
      postalCode: text("postalCode"),
      country: text("country"),
      website: text("website"),
      tags: parseTags(text("tags")),
      customFields: parseCustomFields(required("customFields")),
    })

  const opportunity = () =>
    withoutBlanks({
      pipelineId: text("crmPipelineId"),
      pipelineStageId: text("crmStageId"),
      name: text("name"),
      status: parseStatus(text("status")),
      contactId: text("crmContactId"),
      assignedTo: text("crmUserId"),
      monetaryValue: parseMonetaryValue(text("monetaryValue")),
      customFields: parseCustomFields(
        required("customFields"),
        opportunityFieldKey,
      ),
    })

  const { action } = request
  switch (action) {
    case "searchContacts": {
      const query = required("query")
      if (query.length < MIN_CONTACT_QUERY_LENGTH) {
        throw new InvalidFieldError(
          `Query must be at least ${MIN_CONTACT_QUERY_LENGTH} characters`,
          {
            code: "queryTooShort",
            fields: ["query"],
            min: MIN_CONTACT_QUERY_LENGTH,
          },
        )
      }
      return { action, query, limit: parseLimit(text("limit")) }
    }
    case "searchDuplicateContact":
      return withoutBlanks({
        action,
        email: text("email"),
        phone: text("phone"),
      })
    case "getContact":
    case "deleteContact":
      return { action, contactId: required("crmContactId") }
    case "createContact": {
      const created = contact()
      // Otherwise one blank variable fills the CRM with empty contacts.
      if (Object.keys(created).length === 0) {
        throw new InvalidFieldError("At least one contact field is required", {
          code: "contactEmpty",
        })
      }
      return { action, contact: created }
    }
    case "upsertContact":
      return { action, contact: contact() }
    case "updateContact":
      return {
        action,
        contactId: required("crmContactId"),
        contact: contact(),
      }
    case "searchOpportunities": {
      const { getCalendarEvents } = request.fields
      return {
        action,
        filters: withoutBlanks({
          assignedTo: text("crmUserId"),
          contactId: text("crmContactId"),
          status: parseSearchStatus(text("status")),
          pipelineId: text("crmPipelineId"),
          pipelineStageId: text("crmStageId"),
          query: text("query"),
          campaignId: text("crmCampaignId"),
          country: text("country"),
          getCalendarEvents:
            !getCalendarEvents || getCalendarEvents === "default"
              ? undefined
              : getCalendarEvents === "yes",
          limit: parseLimit(text("limit")),
        }),
      }
    }
    case "getPipelines":
      return { action }
    case "getOpportunity":
    case "deleteOpportunity":
      return { action, opportunityId: required("crmOpportunityId") }
    case "createOpportunity":
      return {
        action,
        opportunity: {
          ...opportunity(),
          pipelineId: required("crmPipelineId"),
          name: required("name"),
          status: parseStatus(required("status")) as CrmOpportunityStatus,
        },
      }
    case "updateOpportunity":
      return {
        action,
        opportunityId: required("crmOpportunityId"),
        opportunity: opportunity(),
      }
    case "upsertOpportunity":
      return {
        action,
        opportunity: {
          ...opportunity(),
          pipelineId: required("crmPipelineId"),
          contactId: required("crmContactId"),
        },
      }
    case "updateOpportunityStatus":
      return {
        action,
        opportunityId: required("crmOpportunityId"),
        status: parseStatus(required("status")) as CrmOpportunityStatus,
      }
    default: {
      const unknown: never = action
      throw new Error(`Unknown CRM action: ${unknown}`)
    }
  }
}

/** Throws only what `resolveText` throws. */
export const prepareLeadConnectorCall = async (
  request: LeadConnectorRequest,
  resolveText: ResolveText,
): Promise<PreparedLeadConnectorCall> => {
  try {
    const values = await resolveFields(request, resolveText)
    if (searchedForBlank(request.action, values)) {
      return { kind: "nothingFound" }
    }
    assertRequired(request.action, values)
    return { kind: "call", call: buildCall(request, values) }
  } catch (error) {
    if (error instanceof InvalidFieldError) {
      return {
        kind: "invalid",
        errorMessage: error.message,
        errorDetails: error.details,
      }
    }
    throw error
  }
}
