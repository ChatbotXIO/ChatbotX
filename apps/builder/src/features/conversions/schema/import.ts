import { destinationKeySchema } from "@chatbotx.io/business"
import {
  conversionActorSchema,
  conversionDestinationRefSchema,
} from "@chatbotx.io/business/conversions/schema"
import {
  conversionEventImportFailureCodes,
  conversionEventImportFields,
  conversionEventImportReasons,
} from "@chatbotx.io/database/partials"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import {
  CONVERSION_IMPORT_SAMPLE_SCAN_ROWS,
  metaCapiCurrencySchema,
  metaCapiTestEventCodeSchema,
} from "@chatbotx.io/utils/meta-capi"
import { locales } from "@chatbotx.io/utils/ui-locale"
import { z } from "zod"
import { contactImportPublicResource } from "@/features/import/schema/public"

const columnMapSchema = z.partialRecord(
  conversionEventImportFields,
  z.string().min(1),
)

export const conversionEventImportHeadersResponse = z.object({
  headers: z
    .array(z.string())
    .describe("Column headers of the first row, in file order."),
  suggestedColumnMap: columnMapSchema.describe(
    "Columns recognised by header name. `conversionEvents.startImport` uses it when `columnMap` is omitted; unrecognised fields are absent.",
  ),
})

export const startConversionEventImportRequest = z.object({
  fileId: zodBigintIdAsString().describe(
    "File id from `conversionEvents.createImportUpload`, after the bytes were uploaded.",
  ),
  destinationKey: destinationKeySchema
    .optional()
    .describe(
      "Where the events are sent. Get the key from `conversionDestinations.list`. Optional when the workspace has exactly one connected Meta destination.",
    ),
  columnMap: columnMapSchema
    .optional()
    .describe(
      "Event field (`eventId`, `eventName`, `eventTime`, `psid`, `phone`, `email`, `orderId`, `orderNumber`, `value`, `currency`) to the file's column header. `orderNumber` is the order number shown in the Orders list and returned by `orders.list` (`1042` or `#1042`), not the name of a Shopify or WooCommerce order: its sale is then sent once per order like any other send (see the workspace's order de-dup setting), its products come from the order, an empty event time is taken from the order (placed, paid, shipped...), and a number the workspace does not have rejects that row (`orderNotFound`). `orderId` stays a free-text id of your own. Omit it to use the columns recognised by name (see `conversionEvents.peekImportHeaders`). Needs a customer column (`psid`, `phone` or `email`), `eventTime` (or `orderNumber`) and either `eventName` or `event`.",
    ),
  event: z
    .string()
    .trim()
    .min(1)
    .max(50)
    .optional()
    .describe(
      "The event for every row that has no event cell, such as `purchase` or `lead`.",
    ),
  currency: metaCapiCurrencySchema
    .optional()
    .describe(
      "The currency for rows that have a value but no currency cell. Defaults to the store currency.",
    ),
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .optional()
    .describe(
      "IANA zone (such as `Asia/Ho_Chi_Minh`) the file's times without an offset are written in. Defaults to the workspace time zone.",
    ),
  allowDuplicates: z
    .boolean()
    .optional()
    .describe(
      "True sends rows that have no Event ID or order id instead of refusing them; importing the same file again then creates duplicates.",
    ),
  dryRun: z
    .boolean()
    .optional()
    .describe(
      "True is a preview: the file is read, matched and counted exactly like a real import, but nothing is stored or sent. Read the counts with `conversionEvents.getImport`, then start the real import with the same `fileId`.",
    ),
})

/** One sample row as a test: the import's own settings, plus the code that routes the event to Test events. */
export const testConversionEventImportRowRequest =
  startConversionEventImportRequest.omit({ dryRun: true }).extend({
    rowNumber: z
      .number()
      .int()
      .min(2)
      .max(CONVERSION_IMPORT_SAMPLE_SCAN_ROWS + 1)
      .optional()
      .describe(
        "The row of the file to send (the header is row 1, so the first data row is 2). Omit it to send the first of the file's first 20 data rows that the import would accept.",
      ),
    testEventCode: metaCapiTestEventCodeSchema.describe(
      "The code Events Manager shows under Test events. It is used for this call only and never stored. This sends a real event to Meta, also shown in Test events; Meta may use it for ad measurement. Use test codes only for testing.",
    ),
  })

export const testConversionEventImportRowResponse = z.object({
  rowNumber: z
    .number()
    .int()
    .describe(
      "The row that was sent (the header is row 1): the one asked for, else the first of the first 20 data rows that the import would accept.",
    ),
  matchedAs: z
    .enum(["chat", "inStore"])
    .describe(
      "`chat` when the row matched a chat customer of the destination, `inStore` when it is sent as an in-store sale.",
    ),
  event: z.string().describe("The Meta event name that was posted."),
  sent: z
    .literal(true)
    .describe("The event reached Meta Test events; nothing was stored."),
})

export const startConversionEventImportResponse = z.object({
  importId: z
    .string()
    .describe(
      "Id of the queued import. Track it with `conversionEvents.getImport`.",
    ),
})

export const conversionEventImportIdParams = z.object({
  id: zodBigintIdAsString().describe(
    "Import id. Get it from `conversionEvents.listImports` or `conversionEvents.startImport`.",
  ),
})

export const conversionEventImportResource = contactImportPublicResource.extend(
  {
    type: z.literal("conversionEvents"),
    destinationKey: z
      .string()
      .nullable()
      .describe("Where the events go; null once the destination is gone."),
    destination: conversionDestinationRefSchema
      .nullable()
      .describe(
        "The destination named (its key, what it is, and its name); null once it is gone.",
      ),
    failureCode: z
      .enum(conversionEventImportFailureCodes)
      .nullable()
      .describe(
        "Why a `failed` import failed as a whole: `noDestination`, `destinationGone`, `destinationNotConnected`, `importTooManyRows` (the file has more rows than one import takes: the rows before the limit were processed, none past it; `errorMessage` names the limit) or `importFailed`. Null for any other status.",
      ),
    dryRun: z.boolean().describe("True for a preview that sends nothing."),
    cancelRequested: z
      .boolean()
      .describe("A stop was requested and the import has not ended yet."),
    startedBy: conversionActorSchema.describe(
      "Who started the import: a member, or `api` for an API token. Null when the member is gone or the import predates this field.",
    ),
    countsByReason: z
      .partialRecord(conversionEventImportReasons, z.number().int())
      .describe(
        "Rows by what became of them: `matched` (a chat customer), `offline` (an in-store sale), `identityNotFound`, `expired`, `invalid`, `orderNotFound`, `duplicate`. The first two are the rows sent.",
      ),
  },
)

export const cancelConversionEventImportResponse = z.object({
  status: z
    .enum(["cancelled", "cancelling"])
    .describe(
      "`cancelled` for an import that had not started; `cancelling` when a running import will stop between two batches, keeping what it already sent.",
    ),
})

/** The template comes in every language of the builder, unlike the products and contacts ones (en, vi). */
export const conversionEventImportTemplateRequest = z.object({
  language: z
    .enum(locales)
    .optional()
    .describe(
      "Language of the column headers, one of the builder's languages (such as `en`, `vi`, `ja` or `pt-BR`). Defaults to the workspace language, and to English for a language without its own template.",
    ),
})
