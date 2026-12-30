import { z } from "zod"
import { LEAD_CONNECTOR_FIELD_KEYS } from "./lead-connector"

/**
 * Which of our own fixed messages a failed CRM action reports, so a client can
 * show it in the reader's language. The CRM's own messages have no code, except
 * `crmErrorWrite`: the CRM's message, followed by ours.
 */
export const leadConnectorErrorCodes = z.enum([
  // The connection
  "notConnected",
  "needsReconnect",
  // The values, refused before the call
  "fieldRequired",
  "oneFieldRequired",
  "contactEmpty",
  "queryTooShort",
  "limitInvalid",
  "statusInvalid",
  "monetaryValueInvalid",
  "customFieldsInvalid",
  "invalidId",
  // The call
  "unreachable",
  "unreachableWrite",
  "timeout",
  "timeoutWrite",
  "httpError",
  "httpErrorWrite",
  "crmErrorWrite",
  "unreadable",
  "unreadableWrite",
  "responseTooLarge",
  "tagsAddedNotRead",
  "unexpected",
])
export type LeadConnectorErrorCode = z.infer<typeof leadConnectorErrorCodes>

/** Never holds a resolved value: it is kept where the message is not. */
export const leadConnectorErrorDetailsSchema = z.object({
  code: leadConnectorErrorCodes.describe(
    "Stable code of the message. A code ending in `Write` means the change may have been saved: check before running it again. `crmErrorWrite` says this after the CRM's own message.",
  ),
  fields: z
    .array(z.enum(LEAD_CONNECTOR_FIELD_KEYS))
    .optional()
    .describe("Keys of the fields the message is about."),
  allowed: z
    .array(z.string())
    .optional()
    .describe("The values the field accepts."),
  min: z.number().optional().describe("Smallest value or length accepted."),
  max: z.number().optional().describe("Largest value accepted."),
  httpStatus: z.number().optional().describe("The CRM's HTTP status."),
})
export type LeadConnectorErrorDetails = z.infer<
  typeof leadConnectorErrorDetailsSchema
>
