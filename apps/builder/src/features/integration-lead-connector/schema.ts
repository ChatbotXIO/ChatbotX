import {
  LEAD_CONNECTOR_ACTION_SPECS,
  leadConnectorErrorDetailsSchema,
  leadConnectorRequestSchema,
} from "@chatbotx.io/flow-config"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"

/**
 * All the flow editor is told about the integration: no ids, tokens, account
 * names or credential details.
 */
export const leadConnectorStatusResource = z.object({
  /** The workspace's own name for the integration. Plain text. */
  name: z.string(),
  /** App keys exist, or an account was connected: the step is offered. */
  available: z.boolean(),
  /** `connected` only when the step can run. */
  connection: z.enum(["connected", "needsReauth", "none"]),
})
export type LeadConnectorStatus = z.infer<typeof leadConnectorStatusResource>

const testRequestShape = z.object({
  request: leadConnectorRequestSchema.describe(
    "The action to run and its field values, as the flow step holds them.",
  ),
  keysToRemove: z
    .string()
    .trim()
    .optional()
    .describe(
      "Comma-separated key names removed at any depth from the response. Search and get actions only.",
    ),
  contactId: zodBigintAsString()
    .optional()
    .describe(
      "Contact whose values fill the `{{variables}}`. Get it from `contacts.list`. Required when a field value holds a variable.",
    ),
})

/** The step schema's rule for keys to remove. */
const refineKeysToRemove = (
  input: z.infer<typeof testRequestShape>,
  ctx: z.RefinementCtx,
) => {
  const { effect } = LEAD_CONNECTOR_ACTION_SPECS[input.request.action]
  if (input.keysToRemove && effect !== "read") {
    ctx.addIssue({
      code: "custom",
      path: ["keysToRemove"],
      message: "Keys to remove applies to search and get actions only",
    })
  }
}

export const testLeadConnectorRequestInput =
  testRequestShape.superRefine(refineKeysToRemove)

export const leadConnectorTestResult = z.object({
  status: z
    .enum(["success", "nothingFound", "failed"])
    .describe(
      "The outcome. A delete can succeed with statusCode 404, and a 2xx with an unreadable body fails.",
    ),
  statusCode: z
    .number()
    .nullable()
    .describe(
      "The CRM's HTTP status; null when nothing was called or reached.",
    ),
  durationMs: z.number().describe("How long the CRM call took."),
  body: z
    .unknown()
    .optional()
    .describe("The CRM's response, without the removed keys."),
  errorMessage: z
    .string()
    .optional()
    .describe("Why the action failed, in English or in the CRM's own words."),
  errorDetails: leadConnectorErrorDetailsSchema
    .optional()
    .describe(
      "The same reason as a code. Absent when `errorMessage` is only the CRM's own.",
    ),
  nothingFound: z.boolean().describe("A search matched no record."),
  partial: z
    .literal("tagsNotAdded")
    .optional()
    .describe("The contact was saved, but its tags were not added."),
  responseOmitted: z
    .literal(true)
    .optional()
    .describe(
      "Only on the replay of an `Idempotency-Key`: nothing was sent again, and `body` and `errorMessage` were not stored. `errorDetails` is kept.",
    ),
})
export type LeadConnectorTestResult = z.infer<typeof leadConnectorTestResult>
