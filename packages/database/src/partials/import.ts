import { isValidTimezone } from "@chatbotx.io/utils/timezone"
import { z } from "zod"
import { channelTypes } from "./channel"

export const importTypes = z.enum([
  "contacts",
  "coupons",
  "products",
  "flow",
  "conversionEvents",
])
export type ImportType = z.infer<typeof importTypes>

export const importFormats = z.enum(["csv", "xlsx", "xls", "json"])
export type ImportFormat = z.infer<typeof importFormats>

export const importStatuses = z.enum([
  "pending",
  "processing",
  "completed",
  "failed",
  "cancelled",
])
export type ImportStatus = z.infer<typeof importStatuses>

const bigintAsStringSchema = z.string().regex(/^\d+$/)

export const contactImportFields = z.enum([
  "contactId",
  "phoneNumber",
  "email",
  "firstName",
  "lastName",
  "sourceUserId",
])
export type ContactImportField = z.infer<typeof contactImportFields>

export const contactImportColumnMapSchema = z
  .object({
    contactId: z.string().optional(),
    phoneNumber: z.string().optional(),
    email: z.string().optional(),
    firstName: z.string().optional(),
    lastName: z.string().optional(),
    // Channel-agnostic column-map key mirroring `ContactInbox.sourceUserId`
    // (e.g. a WhatsApp Business-Scoped User ID). Only whatsapp import extracts
    // it today — see `extractRowData`.
    sourceUserId: z.string().optional(),
  })
  .strip()
export type ContactImportColumnMap = z.infer<
  typeof contactImportColumnMapSchema
>

/**
 * Mapping target: a contact custom field id, or a workspace-level bot field
 * (Account Field) reference in the `bot_field:<id>` token shape used by the
 * combined field picker. A bot field holds ONE value per workspace, so the
 * import applies its mapped column once after completion (last row wins)
 * instead of writing per row.
 */
const contactImportFieldTargetSchema = z.union([
  bigintAsStringSchema,
  z.string().regex(/^bot_field:\d+$/),
])

export const contactImportFieldMappingSchema = z.array(
  z.object({
    column: z.string(),
    customFieldId: contactImportFieldTargetSchema,
  }),
)
export type ContactImportFieldMapping = z.infer<
  typeof contactImportFieldMappingSchema
>

export const countryCodeSchema = z
  .string()
  .regex(/^\+\d{1,4}$/, "Country code must be in E.164 format (e.g. +1, +84)")

export const contactImportMetaSchema = z.object({
  channel: channelTypes,
  countryCode: countryCodeSchema.optional(),
  timezone: z.string().trim().min(1).max(255).optional(),
  columnMap: contactImportColumnMapSchema,
  fieldMapping: contactImportFieldMappingSchema.optional(),
  tagId: bigintAsStringSchema.optional(),
})
export type ContactImportMeta = z.infer<typeof contactImportMetaSchema>

export const couponImportMetaSchema = z.object({
  topicId: bigintAsStringSchema,
})
export type CouponImportMeta = z.infer<typeof couponImportMetaSchema>

export const productImportFields = z.enum([
  "name",
  "sku",
  "price",
  "discount",
  "shortDescription",
  "category",
  "vendor",
  "inventoryQuantity",
  "imageUrl",
  "productUrl",
])
export type ProductImportField = z.infer<typeof productImportFields>

export const productImportColumnMapSchema = z.object({
  name: z.string().min(1),
  sku: z.string().optional(),
  price: z.string().optional(),
  discount: z.string().optional(),
  shortDescription: z.string().optional(),
  category: z.string().optional(),
  vendor: z.string().optional(),
  inventoryQuantity: z.string().optional(),
  imageUrl: z.string().optional(),
  productUrl: z.string().optional(),
})
export type ProductImportColumnMap = z.infer<
  typeof productImportColumnMapSchema
>

export const productImportMetaSchema = z.object({
  columnMap: productImportColumnMapSchema,
  createMissingCategories: z.boolean().default(true),
})
export type ProductImportMeta = z.infer<typeof productImportMetaSchema>

export const flowImportMetaSchema = z.object({
  folderId: z.string().nullable().optional(),
})
export type FlowImportMeta = z.infer<typeof flowImportMetaSchema>

/** Active conversion-events imports one workspace may have at once (previews included). */
export const MAX_ACTIVE_CONVERSION_EVENT_IMPORTS = 3

export const conversionEventImportFields = z.enum([
  "eventId",
  "eventName",
  "eventTime",
  "psid",
  "phone",
  "email",
  "orderId",
  "orderNumber",
  "value",
  "currency",
])
export type ConversionEventImportField = z.infer<
  typeof conversionEventImportFields
>

/** Event field to the file column header that feeds it. */
export const conversionEventImportColumnMapSchema = z.partialRecord(
  conversionEventImportFields,
  z.string().min(1),
)
export type ConversionEventImportColumnMap = z.infer<
  typeof conversionEventImportColumnMapSchema
>

/**
 * Settings of a conversion-events import. The destination is never stored
 * here: it is resolved from the scoped `Import.inboxId`. A test-event code is
 * never stored either (it would end up in logs and exports).
 */
export const conversionEventImportMetaSchema = z.object({
  defaultEventName: z.string().trim().min(1).max(50).optional(),
  defaultCurrency: z.string().trim().min(1).max(10).optional(),
  /** The zone the file's times without an offset are written in (an IANA name). */
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .refine(isValidTimezone, "Use an IANA timezone such as Asia/Ho_Chi_Minh"),
  columnMap: conversionEventImportColumnMapSchema,
  allowDuplicates: z.boolean().default(false),
  /**
   * A preview: the same job, validation and matching run, but no event is
   * stored or sent. The import ends `completed` with the per-reason counts.
   */
  dryRun: z.boolean().default(false),
  /**
   * Who started it: a signed-in member or an API token. Stored at start (no
   * column), so an import of a deleted member is never shown as an API one.
   * Absent on imports that predate the marker.
   */
  startedVia: z.enum(["member", "api"]).optional(),
  /**
   * Whether a row's email / phone may name an existing contact (and so its chat),
   * and likewise its channel id on a channel whose id is a phone or an address.
   * `false` for a member without `emailAndPhone`, who must not learn whether a
   * guess belongs to a contact: such rows go in as in-store sales by hashed data
   * only. Absent (imports that predate it, API tokens) means allowed.
   */
  matchContactsByEmailOrPhone: z.boolean().optional(),
})
export type ConversionEventImportMeta = z.infer<
  typeof conversionEventImportMetaSchema
>

/**
 * What became of one row of a conversion-events import. `matched` and `offline`
 * are stored (and sent); the rest are not.
 */
export const conversionEventImportReasons = z.enum([
  // Matched a chat customer of the destination.
  "matched",
  // Stored as an in-store sale: no chat customer, identified by email / phone.
  "offline",
  // No chat customer matched and no usable email or phone to fall back on.
  "identityNotFound",
  // Older than Meta accepts for the customer kind.
  "expired",
  // A value the row cannot be sent with (event, time, amount, currency, id).
  "invalid",
  // The row names a ChatbotX order number this workspace does not have.
  "orderNotFound",
  // The event already exists (another import, or earlier in this file).
  "duplicate",
])
export type ConversionEventImportReason = z.infer<
  typeof conversionEventImportReasons
>

/** Why a conversion-events import failed as a whole (the run never started or broke); a stable code the UI translates. */
export const conversionEventImportFailureCodes = [
  "noDestination",
  "destinationGone",
  "destinationNotConnected",
  "importTooManyRows",
  "importFailed",
] as const
export type ConversionEventImportFailureCode =
  (typeof conversionEventImportFailureCodes)[number]

/** Outcome counters of a finished (or dry-run) import, keyed by reason code. */
export type ImportResultSummary = {
  countsByReason?: Partial<Record<ConversionEventImportReason, number>>
  /** Only on a failed import. */
  failureCode?: ConversionEventImportFailureCode
}

export const importMetaByType = {
  contacts: contactImportMetaSchema,
  coupons: couponImportMetaSchema,
  products: productImportMetaSchema,
  flow: flowImportMetaSchema,
  conversionEvents: conversionEventImportMetaSchema,
} as const satisfies Record<ImportType, z.ZodTypeAny>
