import {
  adsLeadSources,
  adsLeadStates,
  adsLeadStatuses,
} from "@chatbotx.io/database/partials"
import { isBigintId } from "@chatbotx.io/utils/bigint-id"
import { z } from "zod"

export const discardQuarantinedLeadInputSchema = z.object({
  leadId: z
    .string()
    .refine(isBigintId, "Not a lead id")
    .describe("The id of a lead that is awaiting verification (quarantined)."),
})

export const discardQuarantinedLeadOutputSchema = z.object({
  leadId: z.string(),
  discarded: z.literal(true),
})

const leadIdSchema = z
  .string()
  .refine(isBigintId, "Not a lead id")
  .describe("The id of the lead.")

const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe(
    "Repeating a call with the same key and input returns the first result; the same key with other input is refused (`adsLeadIdempotencyKeyReused`).",
  )

const timestampSchema = z.coerce.date()

export const adsLeadStatusSchema = z.enum(adsLeadStatuses)

const leadStateSchema = z.enum(adsLeadStates)

export const leadSummarySchema = z.object({
  id: z.string(),
  state: leadStateSchema.describe(
    "`ready` is complete; `received`, `processing` and `partial` are still being read; `failed` waits for a retry or ended; `quarantined` awaits verification.",
  ),
  source: z.enum(adsLeadSources),
  network: z
    .string()
    .describe("`meta`, `google`, or `none` for a conversation lead."),
  leadgenId: z
    .string()
    .describe("The network's id of the lead (`conv:...` for a conversation)."),
  formId: z.string().nullable(),
  formName: z.string().nullable(),
  adId: z.string().nullable(),
  adName: z.string().nullable(),
  adsetId: z.string().nullable(),
  adsetName: z.string().nullable(),
  campaignId: z.string().nullable(),
  campaignName: z.string().nullable(),
  contactId: z.string().nullable(),
  status: adsLeadStatusSchema,
  value: z.string().nullable().describe("An exact decimal."),
  currency: z.string().nullable(),
  version: z.number().int(),
  isTest: z.boolean(),
  recovered: z.boolean(),
  erased: z.boolean().describe("The lead was erased: its answers are gone."),
  submittedAt: timestampSchema.nullable(),
  receivedAt: timestampSchema.nullable(),
  closedAt: timestampSchema.nullable(),
  failureReason: z.string().nullable(),
})

export const leadFiltersSchema = z.object({
  status: z
    .array(adsLeadStatusSchema)
    .max(5)
    .optional()
    .describe("Only leads with one of these statuses."),
  state: z
    .array(leadStateSchema)
    .max(7)
    .optional()
    .describe("Only leads in one of these processing states."),
  network: z
    .string()
    .max(32)
    .optional()
    .describe(
      "Only leads of this network (`meta`, `google`; `none` for conversation leads).",
    ),
  source: z
    .enum(adsLeadSources)
    .optional()
    .describe(
      "`form` for a network lead form, `conversation` for a lead made from a conversation.",
    ),
  formId: z
    .string()
    .max(64)
    .optional()
    .describe("Only leads of this network lead form."),
  contactId: z
    .string()
    .refine(isBigintId, "Not a contact id")
    .optional()
    .describe("Only leads of this contact."),
  isTest: z
    .boolean()
    .optional()
    .describe("Test leads are left out unless this is true."),
  submittedFrom: timestampSchema
    .optional()
    .describe("Only leads submitted at or after this time."),
  submittedTo: timestampSchema
    .optional()
    .describe("Only leads submitted before this time."),
})

export const listLeadsInputSchema = leadFiltersSchema.extend({
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .describe("How many leads to return (1 to 100)."),
  cursor: z
    .string()
    .max(200)
    .optional()
    .describe("The `nextCursor` of the previous page."),
})

export const listLeadsOutputSchema = z.object({
  items: z.array(leadSummarySchema),
  nextCursor: z.string().nullable(),
})

export const getLeadInputSchema = z.object({ leadId: leadIdSchema })

export const leadDetailSchema = leadSummarySchema.extend({
  answers: z
    .array(z.object({ name: z.string(), values: z.array(z.string()) }))
    .nullable()
    .describe("The form's answers as received. Personal data."),
  history: z.array(
    z.object({
      fromStatus: z.string(),
      toStatus: z.string(),
      version: z.number().int(),
      via: z.string(),
      actorUserId: z.string().nullable(),
      createdAt: timestampSchema,
    }),
  ),
})

export const leadChangeResultSchema = z.object({
  leadId: z.string(),
  status: adsLeadStatusSchema,
  value: z.string().nullable(),
  currency: z.string().nullable(),
  version: z.number().int(),
})

export const setLeadStatusInputSchema = z.object({
  leadId: leadIdSchema,
  status: adsLeadStatusSchema.describe("The status to move the lead to."),
  expectedVersion: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "The `version` you read; a different current version is refused (`adsLeadStale`).",
    ),
  idempotencyKey: idempotencyKeySchema,
})

export const setLeadValueInputSchema = z.object({
  leadId: leadIdSchema,
  value: z
    .string()
    .regex(/^\d{1,14}(\.\d{1,6})?$/, "An exact decimal, e.g. 1250000.50")
    .nullable()
    .describe("An exact decimal, or null to clear the value and the currency."),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, "An ISO 4217 code, e.g. VND")
    .nullable()
    .describe("The ISO 4217 currency of the value, or null to clear it."),
  expectedVersion: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      "The `version` you read; a different current version is refused (`adsLeadStale`).",
    ),
  idempotencyKey: idempotencyKeySchema,
})

export const createLeadFromContactInputSchema = z.object({
  contactId: z
    .string()
    .refine(isBigintId, "Not a contact id")
    .describe("The contact whose conversation becomes a lead."),
  inboxId: z
    .string()
    .refine(isBigintId, "Not an inbox id")
    .optional()
    .describe(
      "The inbox of the conversation; omit for a conversation that is not tied to one.",
    ),
  touchId: z
    .string()
    .refine(isBigintId, "Not a touch id")
    .optional()
    .describe(
      "The ad touch (a `ContactReferralEvent` id) the lead comes from; omit for a conversation that is not from an ad.",
    ),
  idempotencyKey: idempotencyKeySchema,
})

export const createLeadFromContactOutputSchema = z.object({
  leadId: z.string(),
  occurrence: z.number().int(),
  created: z
    .boolean()
    .describe(
      "False when the conversation already had an open lead, which is returned.",
    ),
})

export const closeLeadOutputSchema = z.object({
  leadId: z.string(),
  closed: z.literal(true),
})

export const eraseLeadOutputSchema = z.object({
  leadId: z.string(),
  erased: z.literal(true),
})

export const eraseContactLeadsInputSchema = z.object({
  contactId: z
    .string()
    .refine(isBigintId, "Not a contact id")
    .describe("The contact whose leads are erased; the contact stays."),
})

export const eraseContactLeadsOutputSchema = z.object({
  contactId: z.string(),
  erasedLeadIdentities: z.number().int(),
})

export const leadExportSchema = z.object({
  exportId: z.string(),
  status: z.enum([
    "queued",
    "running",
    "ready",
    "failed",
    "invalidated",
    "expired",
  ]),
  rowCount: z.number().int().nullable(),
  expiresAt: timestampSchema.nullable(),
  createdAt: timestampSchema,
  failureReason: z.string().nullable(),
})

export const createLeadExportInputSchema = leadFiltersSchema

export const getLeadExportInputSchema = z.object({
  exportId: z
    .string()
    .refine(isBigintId, "Not an export id")
    .describe("The id returned by `ads.exportLeads`."),
})

export const downloadLeadExportOutputSchema = z.object({
  exportId: z.string(),
  url: z
    .string()
    .describe(
      "A private link that works for one minute. Ask again for a new one.",
    ),
  expiresInSeconds: z.number().int(),
})

export const recoverLeadsInputSchema = z.object({
  integrationId: z
    .string()
    .refine(isBigintId, "Not an integration id")
    .optional()
    .describe("One Messenger integration; omit to check every connected Page."),
})

export const recoverLeadsOutputSchema = z.object({
  pagesChecked: z.number().int(),
  formsChecked: z.number().int(),
  leadsFound: z.number().int(),
  receiptsStored: z.number().int(),
  complete: z
    .boolean()
    .describe(
      "False when the time allowed ran out; the next run continues where this one stopped.",
    ),
})

const endpointIdSchema = z
  .string()
  .refine(isBigintId, "Not a lead form address id")
  .describe("The id of the lead form address (`ads.listLeadWebhookEndpoints`).")

export const leadWebhookEndpointSchema = z.object({
  id: z.string(),
  network: z.literal("google"),
  adAccountId: z
    .string()
    .describe("The Google Ads customer id the forms belong to."),
  adAccountName: z.string().nullable(),
  url: z
    .string()
    .describe(
      "Paste this as the webhook URL of the lead form in Google Ads. It stays the same when the key is rotated.",
    ),
  keyHint: z
    .string()
    .describe(
      "The last characters of the current key, to tell which key Google Ads holds.",
    ),
  previousKeyValidUntil: timestampSchema
    .nullable()
    .describe(
      "After a rotation the old key still works until then; null when none does.",
    ),
  lastReceivedAt: timestampSchema
    .nullable()
    .describe(
      "When Google last delivered a lead (real or test) to this address.",
    ),
  lastTestReceivedAt: timestampSchema
    .nullable()
    .describe(
      'When Google last delivered a test lead ("Send test data" in Google Ads).',
    ),
  createdAt: timestampSchema,
})

export const leadWebhookEndpointWithKeySchema =
  leadWebhookEndpointSchema.extend({
    key: z
      .string()
      .nullable()
      .describe(
        "The key to paste in Google Ads. Shown this once and never stored: rotate for a new one. A replay of the same Idempotency-Key never returns it (null): rotate to get a new key.",
      ),
  })

export const listLeadWebhookEndpointsOutputSchema = z.object({
  items: z.array(leadWebhookEndpointSchema),
})

export const createLeadWebhookEndpointInputSchema = z.object({
  network: z
    .literal("google")
    .default("google")
    .describe(
      "The network the lead forms are on. Only `google` today; the address is made for the workspace's connected Google Ads account.",
    ),
})

export const leadWebhookEndpointInputSchema = z.object({
  endpointId: endpointIdSchema,
})

export const deleteLeadWebhookEndpointOutputSchema = z.object({
  endpointId: z.string(),
  deleted: z.literal(true),
})
