import {
  CONTACT_AD_IDS_LIMIT,
  channelTypes,
  FULL_NAME_MAX_LENGTH,
  fileStatuses,
  genderTypes,
} from "@chatbotx.io/database/partials"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { contactFilterCriteriaSchema } from "@/features/contact-filter/schema"
import type { RefreshProfileFacts } from "./public/refresh-profile"
import type { ContactResource } from "./resource"

/**
 * A BSUID is never digits-only (Meta's shape is `<country>.<id>`), so it can
 * never be mistaken for a phone-based `wa_id` in `ContactInbox.sourceId`.
 */
const WHATSAPP_BSUID_PATTERN = /^(?!\d+$)[A-Za-z0-9._-]+$/

/**
 * The full name a caller writes, as the channel or a member gave it: shown
 * instead of first + last, which stay as they are. `""` clears it.
 */
export const contactFullName = z.string().trim().max(FULL_NAME_MAX_LENGTH)

export const contactPrefix = "sys"
export const contactFieldPrefix = "cus"
export const contactTagPrefix = "tag"

export const createContactRequest = z
  .object({
    phoneNumber: z
      .union([
        z.literal(""),
        z
          .string()
          .min(10)
          .max(20)
          .regex(/\+?\d{10,20}/),
      ])
      .optional()
      .describe(
        "Contact's phone number (on WhatsApp this is the WhatsApp ID / `wa_id`). When `channel` is `whatsapp`, provide this, `sourceUserId`, or both.",
      ),
    sourceUserId: z
      .union([
        z.literal(""),
        z
          .string()
          .trim()
          .max(255)
          .regex(WHATSAPP_BSUID_PATTERN, "Invalid WhatsApp BSUID"),
      ])
      .optional()
      .describe(
        "WhatsApp Business-Scoped User ID (BSUID, e.g. `US.13491208655302741918`), for users who hide their phone number. Only for `channel` `whatsapp`; provide this, `phoneNumber`, or both. Without a phone number the contact is keyed and messaged by this BSUID.",
      ),
    email: z
      .union([z.literal(""), z.email().max(100)])
      .describe("Contact's email address. Required when `channel` is `smtp`."),
    contactId: z
      .string()
      .max(255)
      .optional()
      .describe(
        "Channel-specific user id (e.g. Messenger PSID). Required for channels other than webchat/omnichannel.",
      ),
    firstName: z
      .optional(z.string().trim().max(100))
      .describe("Contact's first name."),
    lastName: z
      .optional(z.string().trim().max(100))
      .describe("Contact's last name."),
    fullName: contactFullName
      .optional()
      .describe(
        `Contact's full name (up to ${FULL_NAME_MAX_LENGTH} characters), shown exactly as given instead of first name + last name. First and last name are stored as sent and are not derived from it.`,
      ),
    gender: genderTypes.describe("Contact's gender."),
    channel: channelTypes.describe(
      "Channel this contact is reachable on; determines which of phoneNumber/email/contactId is required.",
    ),
    inboxId: zodBigintAsString("Please select an inbox").describe(
      "Inbox id (numeric string) to create the contact in. Get it from `inboxes.list`.",
    ),
  })
  .superRefine((data, ctx) => {
    const ch = data.channel
    if (ch !== channelTypes.enum.whatsapp && data.sourceUserId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["sourceUserId"],
        message: "BSUID is only supported for WhatsApp",
      })
    }
    if (ch === channelTypes.enum.whatsapp) {
      if (!(data.phoneNumber || data.sourceUserId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["phoneNumber"],
          message: "Enter a phone number or a BSUID for WhatsApp",
        })
      }
    } else if (ch === channelTypes.enum.smtp) {
      if (!data.email) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["email"],
          message: "Email is required for the Email channel",
        })
      }
    } else if (
      ch !== channelTypes.enum.webchat &&
      ch !== channelTypes.enum.omnichannel &&
      !data.contactId
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["contactId"],
        message: "User ID is required for this channel",
      })
    }
  })
export type CreateContactRequest = z.infer<typeof createContactRequest>

export const createContactResponse = z.object({
  id: zodBigintAsString(),
})
export type CreateContactResponse = z.infer<typeof createContactResponse>

/**
 * Standard fields and custom fields by key (any other string key is accepted
 * and ignored by the writer). `fullName` is declared so API clients, the CLI
 * and MCP can send it: up to 200 characters, `""` clears it.
 */
export const updateContactFieldRequest = z
  .object({
    fullName: contactFullName
      .optional()
      .describe(
        `Contact's full name (up to ${FULL_NAME_MAX_LENGTH} characters), shown exactly as given instead of first name + last name, which stay as they are. \`""\` clears it.`,
      ),
  })
  .catchall(z.string())
export type UpdateContactFieldRequest = z.infer<
  typeof updateContactFieldRequest
>

export const exportContactsFilter = z.object({
  keyword: z
    .string()
    .max(200)
    .optional()
    .describe(
      "Case-insensitive match against the contact's name, email, or phone. A multi-word keyword matches when every word appears in the first or last name, in any order (max 6 words).",
    ),
  contactFilter: contactFilterCriteriaSchema
    .optional()
    .describe(
      "Structured filter for advanced matching beyond keyword. See `contacts.listFilterFields` for the field/operator reference.",
    ),
})
export type ExportContactsFilter = z.infer<typeof exportContactsFilter>

const EXPORT_FIELD_KEY = /^(sys|cus|tag):.+/
const EXPORT_FIELD_KEY_MESSAGE =
  "Use sys:<column>, cus:<customFieldId> or tag:<tagId>"

export const exportContactsRequest = z
  .object({
    fields: z
      .array(
        z
          .string()
          .regex(EXPORT_FIELD_KEY, EXPORT_FIELD_KEY_MESSAGE)
          // `sys:fullName` is the name column; the stored text behind it is internal.
          .refine((key) => key !== "sys:displayName", EXPORT_FIELD_KEY_MESSAGE),
      )
      .min(1)
      .describe(
        `CSV columns, each prefixed by kind: \`sys:<column>\` for a contact column (firstName, lastName, fullName, email, phoneNumber, gender, source, lastReadAt, blockedAt, contactId = platform id, sourceUserId = WhatsApp BSUID, adIds = every ad id the contact came from, oldest first, at most ${CONTACT_AD_IDS_LIMIT}), \`cus:<customFieldId>\` for a custom field, \`tag:<tagId>\` for a tag (yes/no column). A key without a prefix is rejected.`,
      ),
    contactIds: z
      .array(zodBigintAsString())
      .optional()
      .describe(
        "Specific contact ids to export. Required unless `exportAll` is true.",
      ),
    exportAll: z
      .boolean()
      .optional()
      .describe(
        "Export every contact matching `filter` (or the whole workspace if omitted).",
      ),
    filter: exportContactsFilter
      .optional()
      .describe("Narrows which contacts `exportAll` exports."),
  })
  .refine(
    (data) => (data.exportAll ? true : (data.contactIds?.length ?? 0) > 0),
    {
      message: "Either contactIds or exportAll must be provided",
      path: ["contactIds"],
    },
  )
export type ExportContactsRequest = z.infer<typeof exportContactsRequest>

export const exportContactsResponse = z.object({
  fileId: zodBigintAsString().describe(
    "Export file id (numeric string). Poll `contacts.getExportFile` with it.",
  ),
})
export type ExportContactsResponse = z.infer<typeof exportContactsResponse>

export const getExportFileRequest = z.object({
  workspaceId: zodBigintAsString(),
  fileId: zodBigintAsString(),
})
export type GetExportFileRequest = z.infer<typeof getExportFileRequest>

export const getExportFileResponse = z.object({
  status: fileStatuses,
  fileName: z.string(),
  downloadUrl: z.string().nullable(),
  totalRecords: z.number().nullable(),
})
export type GetExportFileResponse = z.infer<typeof getExportFileResponse>

export const refreshContactProfileRequest = z.object({
  contactInboxId: zodBigintAsString(),
  mode: z.enum(["automatic", "explicit"]).optional(),
})
export type RefreshContactProfileRequest = z.infer<
  typeof refreshContactProfileRequest
>

// Builder-level reasons a refresh produced no update. Mirrors
// `ContactProfileRefreshResult["reason"]`
// (`packages/business/src/contact/profile-refresh/service.ts`) plus
// `channelNotCapable` — the one outcome the business service never produces
// since `refresh()` never inspects the channel name.
export type RefreshContactProfileSkippedReason =
  | "profileComplete"
  | "coolingDown"
  | "channelNotCapable"

/** Client contract for `refreshContactProfileAction` — `failed` and
 * `unavailable` are returned, never thrown. `profileFacts` is only set by an
 * explicit refresh of a contact on a channel that reports relationship facts. */
export type RefreshContactProfileResult = (
  | {
      status: "updated"
      contact: ContactResource
      /** The language just stored on the refreshed contact inbox, if any. */
      language?: string
    }
  | { status: "skipped"; reason: RefreshContactProfileSkippedReason }
  | { status: "unavailable" }
  | { status: "failed" }
) & { profileFacts?: RefreshProfileFacts }
