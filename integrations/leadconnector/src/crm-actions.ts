/**
 * The CRM calls of the flow step and the request each one sends. Inputs are
 * already resolved and validated, with blank values removed.
 */

/** Names a field by `id` or `key`. */
export type CrmCustomField = {
  id?: string
  key?: string
  fieldValue: unknown
}

export type CrmContactInput = {
  firstName?: string
  lastName?: string
  name?: string
  email?: string
  phone?: string
  address1?: string
  city?: string
  state?: string
  postalCode?: string
  country?: string
  website?: string
  /** Added to the contact's tags; never replaces them. */
  tags?: string[]
  customFields?: CrmCustomField[]
}

export type CrmOpportunityStatus = "open" | "won" | "lost" | "abandoned"

export type CrmOpportunityInput = {
  pipelineId?: string
  pipelineStageId?: string
  name?: string
  status?: CrmOpportunityStatus
  contactId?: string
  assignedTo?: string
  monetaryValue?: number
  customFields?: CrmCustomField[]
}

export type CrmOpportunitySearch = {
  assignedTo?: string
  contactId?: string
  status?: CrmOpportunityStatus | "all"
  pipelineId?: string
  pipelineStageId?: string
  query?: string
  campaignId?: string
  country?: string
  getCalendarEvents?: boolean
  limit: number
}

export type CrmCall =
  | { action: "searchContacts"; query: string; limit: number }
  | { action: "searchDuplicateContact"; email?: string; phone?: string }
  | { action: "getContact"; contactId: string }
  | { action: "createContact"; contact: CrmContactInput }
  | { action: "updateContact"; contactId: string; contact: CrmContactInput }
  | { action: "upsertContact"; contact: CrmContactInput }
  | { action: "deleteContact"; contactId: string }
  | { action: "searchOpportunities"; filters: CrmOpportunitySearch }
  | { action: "getPipelines" }
  | { action: "getOpportunity"; opportunityId: string }
  | {
      action: "createOpportunity"
      opportunity: CrmOpportunityInput & {
        pipelineId: string
        name: string
        status: CrmOpportunityStatus
      }
    }
  | {
      action: "updateOpportunity"
      opportunityId: string
      opportunity: Omit<CrmOpportunityInput, "contactId">
    }
  | {
      action: "upsertOpportunity"
      opportunity: CrmOpportunityInput & {
        pipelineId: string
        contactId: string
      }
    }
  | { action: "deleteOpportunity"; opportunityId: string }
  | {
      action: "updateOpportunityStatus"
      opportunityId: string
      status: CrmOpportunityStatus
    }

export type CrmRequest = {
  method: "get" | "post" | "put" | "patch" | "delete"
  path: string
  searchParams?: Record<string, string>
  json?: object
  /** False when sending it twice could create a second record. */
  safeToRepeat: boolean
  /** It changes the CRM's data. */
  isWrite: boolean
  /** A delete: "not found" after an attempt that may have acted means done. */
  isDelete?: boolean
}

export class InvalidCrmIdError extends Error {}

const pathId = (id: string) => {
  // A URL parser resolves dot segments, encoded or not, to another route, and
  // without an id the path is the collection's own.
  if (!id.trim() || id === "." || id === "..") {
    throw new InvalidCrmIdError()
  }
  return encodeURIComponent(id)
}

const request = (
  method: CrmRequest["method"],
  path: string,
  extra: Partial<
    Pick<
      CrmRequest,
      "json" | "searchParams" | "safeToRepeat" | "isWrite" | "isDelete"
    >
  > = {},
): CrmRequest => ({
  method,
  path,
  safeToRepeat: true,
  isWrite: method !== "get",
  ...extra,
})

const toSearchParams = (values: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(values)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, String(value)]),
  )

/** The contact's own fields: no tags, and no empty custom field list. */
export const contactFieldsBody = ({
  tags: _tags,
  customFields,
  ...fields
}: CrmContactInput) => ({
  ...fields,
  ...(customFields?.length ? { customFields } : {}),
})

const opportunityBody = ({ customFields, ...fields }: CrmOpportunityInput) => ({
  ...fields,
  ...(customFields?.length ? { customFields } : {}),
})

export const getContactRequest = (contactId: string) =>
  request("get", `contacts/${pathId(contactId)}`)

export const addContactTagsRequest = (contactId: string, tags: string[]) =>
  request("post", `contacts/${pathId(contactId)}/tags`, { json: { tags } })

/** The main request of a call. Tags for an existing contact are added apart. */
export const buildCrmRequest = (call: CrmCall): CrmRequest => {
  switch (call.action) {
    case "searchContacts":
      return request("post", "contacts/search", {
        json: { query: call.query, pageLimit: call.limit },
        isWrite: false,
      })
    case "searchDuplicateContact":
      return request("get", "contacts/search/duplicate", {
        searchParams: toSearchParams({
          email: call.email,
          number: call.phone,
        }),
      })
    case "getContact":
      return getContactRequest(call.contactId)
    case "createContact": {
      const { tags } = call.contact
      return request("post", "contacts", {
        json: {
          ...contactFieldsBody(call.contact),
          ...(tags?.length ? { tags } : {}),
        },
        safeToRepeat: false,
      })
    }
    case "updateContact":
      return request("patch", `contacts/${pathId(call.contactId)}`, {
        json: contactFieldsBody(call.contact),
      })
    case "upsertContact":
      return request("post", "contacts/upsert", {
        json: contactFieldsBody(call.contact),
      })
    case "deleteContact":
      return request("delete", `contacts/${pathId(call.contactId)}`, {
        isDelete: true,
      })
    case "searchOpportunities":
      return request("get", "opportunities/search", {
        searchParams: toSearchParams(call.filters),
      })
    case "getPipelines":
      return request("get", "opportunities/pipelines")
    case "getOpportunity":
      return request("get", `opportunities/${pathId(call.opportunityId)}`)
    case "createOpportunity":
      return request("post", "opportunities/", {
        json: opportunityBody(call.opportunity),
        safeToRepeat: false,
      })
    case "updateOpportunity":
      return request("put", `opportunities/${pathId(call.opportunityId)}`, {
        json: opportunityBody(call.opportunity),
      })
    case "upsertOpportunity":
      return request("post", "opportunities/upsert", {
        json: opportunityBody(call.opportunity),
      })
    case "deleteOpportunity":
      return request("delete", `opportunities/${pathId(call.opportunityId)}`, {
        isDelete: true,
      })
    case "updateOpportunityStatus":
      return request(
        "put",
        `opportunities/${pathId(call.opportunityId)}/status`,
        { json: { status: call.status } },
      )
    default: {
      const unknown: never = call
      throw new Error(`Unknown CRM action: ${JSON.stringify(unknown)}`)
    }
  }
}
