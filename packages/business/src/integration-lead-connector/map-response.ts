import type {
  LeadConnectorAction,
  LeadConnectorMapping,
} from "@chatbotx.io/flow-config"
import {
  readJsonPath,
  stringifyJsonPathValue,
} from "@chatbotx.io/utils/json-path"
import { contactCustomFieldService } from "../contact-custom-field/service"
import { logger } from "../logger"
import type { ResolveText } from "./prepare-call"

/** What is read from a CRM response: the search outcome and the saved values. */

const EMPTY_SEARCH_LISTS: Partial<Record<LeadConnectorAction, string>> = {
  searchContacts: "contacts",
  searchOpportunities: "opportunities",
}

export const isNothingFound = (
  action: LeadConnectorAction,
  body: unknown,
): boolean => {
  if (typeof body !== "object" || body === null) {
    return false
  }
  const record = body as Record<string, unknown>
  if (action === "searchDuplicateContact") {
    return record.contact === null
  }
  const key = EMPTY_SEARCH_LISTS[action]
  const list = key ? record[key] : undefined
  return Array.isArray(list) && list.length === 0
}

const without = (value: unknown, keys: Set<string>): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => without(item, keys))
  }
  if (typeof value !== "object" || value === null) {
    return value
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !keys.has(key))
      .map(([key, item]) => [key, without(item, keys)]),
  )
}

/** A copy of `body` without the comma-separated key names, at any depth. */
export const removeResponseKeys = (
  body: unknown,
  keysToRemove: string | undefined,
): unknown => {
  const keys = new Set(
    (keysToRemove ?? "")
      .split(",")
      .map((key) => key.trim())
      .filter(Boolean),
  )
  return keys.size ? without(body, keys) : body
}

export type SaveLeadConnectorMappingInput = {
  workspaceId: string
  contactId: string
  body: unknown
  mapping: LeadConnectorMapping[]
  resolveText: ResolveText
}

/**
 * Saves response values to the contact's custom fields, one row at a time so
 * that one failing row does not stop the others. Never throws.
 */
export const saveLeadConnectorMapping = async ({
  workspaceId,
  contactId,
  body,
  mapping,
  resolveText,
}: SaveLeadConnectorMappingInput): Promise<void> => {
  for (const { jsonPath, outputFieldId, fallback } of mapping) {
    try {
      const value =
        stringifyJsonPathValue(readJsonPath(body, jsonPath)) ??
        (fallback
          ? (await resolveText(fallback)).trim() || undefined
          : undefined)
      if (value === undefined) {
        continue
      }
      await contactCustomFieldService.setValues({
        workspaceId,
        contactId,
        fields: [{ customFieldId: outputFieldId, value }],
      })
    } catch (error) {
      // Only the name: a database error repeats the value it was given.
      logger.error(
        {
          workspaceId,
          contactId,
          customFieldId: outputFieldId,
          errorName: error instanceof Error ? error.name : typeof error,
        },
        "Failed to save a LeadConnector response value",
      )
    }
  }
}
