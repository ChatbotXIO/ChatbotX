import { createImportUpload, importService } from "@chatbotx.io/business/import"
import {
  sendConversionImportSampleRowFromRequest,
  startConversionEventImportFromRequest,
} from "@chatbotx.io/business/import/conversion-event-import-request"
import {
  getConversionImportView,
  listConversionImportsView,
} from "@chatbotx.io/business/import/conversion-event-import-view"
import { resolveLocale } from "@chatbotx.io/utils/ui-locale"
import {
  importHeadersPublicRequest,
  importUploadUrlPublicRequest,
  importUploadUrlPublicResponse,
  listContactImportsPublicRequest,
  productImportTemplatePublicResponse,
} from "@/features/import/schema/public"
import { mcpSpec } from "@/lib/orpc/mcp-annotations"
import {
  possibleErrorsOnCreatingImportUpload,
  possibleErrorsOnFindingResource,
  possibleErrorsOnListingResource,
  possibleErrorsOnPeekingImportHeaders,
} from "@/lib/orpc/orpc-error-helper"
import { publicListResponse, withListPagingNote } from "@/lib/public-api/list"
import { CONVERSION_EVENT_IMPORT_CANCEL_TOKEN_PATH } from "@/lib/workspace/authorize-workspace-access"
import { workspaceTokenAuthAPIForScope } from "@/orpc"
import {
  possibleErrorsOnCancellingConversionEventImport,
  possibleErrorsOnStartingConversionEventImport,
  possibleErrorsOnTestingConversionEventImportRow,
} from "../lib/error-sets"
import { conversionEventImportTemplateFile } from "../lib/import-template"
import { peekConversionImportHeaders } from "../lib/peek-import-headers"
import { assertConversionEventsSendNotRateLimited } from "../lib/rate-limit"
import {
  cancelConversionEventImportResponse,
  conversionEventImportHeadersResponse,
  conversionEventImportIdParams,
  conversionEventImportResource,
  conversionEventImportTemplateRequest,
  startConversionEventImportRequest,
  startConversionEventImportResponse,
  testConversionEventImportRowRequest,
  testConversionEventImportRowResponse,
} from "../schema/import"

const workspaceTokenAuthAPI = workspaceTokenAuthAPIForScope("ads")

const TAGS = ["Conversions"]

/**
 * `/v1/conversion-events/imports*`: the same flow as `/v1/products/imports*`
 * (template, presigned upload, headers, start, list, get) plus a cancel. A
 * preview is an import started with `dryRun: true`.
 */
export const conversionEventImportsPublicRouter = {
  getImportTemplate: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversion-events/import-template",
      summary: "Get conversion import template",
      description:
        "Returns the XLSX template for conversion imports as base64 (`contentBase64`): a header row in `language` (any builder language; default the workspace language, English where there is none) that the columns are recognised by, plus an in-store and a chat example row. Decode it to a .xlsx file, fill it in, then upload it with `conversionEvents.createImportUpload`.",
      tags: TAGS,
    })
    .input(conversionEventImportTemplateRequest)
    .output(productImportTemplatePublicResponse)
    .errors(possibleErrorsOnFindingResource)
    .handler(async ({ context, input }) => {
      const locale = resolveLocale(input.language ?? context.workspace.language)
      return await conversionEventImportTemplateFile(locale)
    }),

  createImportUpload: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversion-events/imports/upload-url",
      summary: "Create conversion import upload URL",
      description:
        "Step 1 of a conversion import: declares the CSV or XLSX (`fileName`, `mimeType`, `fileSize` in bytes; CSV up to 100,000 rows / 20 MB, XLSX up to 20,000 rows / 10 MB) and returns a presigned `presignedPostUrl` plus a `fileId`. Upload the file bytes to `presignedPostUrl` with an HTTP PUT, then start the import with `conversionEvents.startImport` using that `fileId`.",
      successStatus: 201,
      tags: TAGS,
    })
    .input(importUploadUrlPublicRequest)
    .output(importUploadUrlPublicResponse)
    .errors(possibleErrorsOnCreatingImportUpload)
    .handler(
      async ({ context, input }) =>
        await createImportUpload({
          ...input,
          workspaceId: context.workspace.id,
          userId: null,
          type: "conversionEvents",
        }),
    ),

  peekImportHeaders: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversion-events/imports/files/{fileId}/headers",
      summary: "Read conversion import file headers",
      description:
        "Returns the column headers of an uploaded conversion import file and `suggestedColumnMap`, the columns recognised by name. Optional: `conversionEvents.startImport` applies the same suggestion when `columnMap` is omitted. Call `conversionEvents.createImportUpload` and upload the file first.",
      tags: TAGS,
    })
    .input(importHeadersPublicRequest)
    .output(conversionEventImportHeadersResponse)
    .errors(possibleErrorsOnPeekingImportHeaders)
    .handler(
      async ({ context, input }) =>
        await peekConversionImportHeaders({
          workspaceId: context.workspace.id,
          fileId: input.fileId,
        }),
    ),

  startImport: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversion-events/imports",
      // A real import sends every row to Meta, so an agent confirms it first.
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
      summary: "Import conversion events from file",
      description:
        "Starts an asynchronous import of past sales or leads from an uploaded CSV or XLSX file and sends each row to Meta. Flow: `conversionEvents.getImportTemplate` for the format, `conversionEvents.createImportUpload` to get a `fileId` and upload URL, upload the file, then call this with `fileId`. Every row is matched to a chat customer of the destination (by PSID, then phone or email); a row that cannot be sent as a chat event but has an email or phone is sent as an in-store sale instead. Pass `dryRun: true` first to preview: the same job reads and counts every row without storing or sending anything, and `conversionEvents.getImport` then shows `countsByReason` and `errorSample`. `columnMap`, `event`, `currency` and `timezone` are optional; a `columnMap` that names a column the file does not have is refused with `conversionImportColumnMapInvalid` (422, the message names the missing columns), and an XLSX file over its row limit (20,000 rows) is refused with `importTooManyRows` before anything starts. A CSV over its limit (100,000 rows) cannot be counted without reading it: the import processes the rows up to the limit, ends `failed` with `failureCode` `importTooManyRows` and imports nothing past it. Rows have a stable identity from an Event ID or Order ID column, so importing a file twice sends nothing twice. Returns an `importId` immediately. One real import runs per destination at a time (409), and at most 3 imports run per workspace (429).",
      successStatus: 201,
      tags: TAGS,
    })
    .input(startConversionEventImportRequest)
    .output(startConversionEventImportResponse)
    .errors(possibleErrorsOnStartingConversionEventImport)
    .handler(
      async ({ context, input }) =>
        await startConversionEventImportFromRequest({
          workspaceId: context.workspace.id,
          // A token or OAuth/MCP call has no member (mobile sessions never reach
          // this route), so the import reads `api`, like the upload.
          userId: null,
          request: input,
        }),
    ),

  testImportRow: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: "/v1/conversion-events/imports/test-row",
      // Posts to Meta Test events, so an agent confirms it with the person first.
      spec: mcpSpec({ hitlPolicy: "confirm_outbound" }),
      summary: "Test conversion import row",
      description:
        "Sends one data row of an uploaded conversion file to Meta Test events (Events Manager → Test events), so you can watch one event arrive before running the import. By default it sends the first of the file's first 20 data rows that the import would accept; pass `rowNumber` (the header is row 1, so the first data row is 2) to send that row instead. Takes the settings of `conversionEvents.startImport` (`fileId`, `destinationKey`, `columnMap`, `event`, `currency`, `timezone`, `allowDuplicates`) plus `testEventCode`, the code Events Manager shows: it is used for this call only and never stored. The row goes through the import's own reading and matching, so a row the import would refuse when reading or matching it is refused here (duplicates of events already sent, or of rows repeated in the file, are not checked) with `conversionImportSampleRowRefused` (`data.rowCode` says why); a `rowNumber` past the end of the file returns `conversionImportSampleRowNotFound`, and a file with no data row `conversionImportFileHasNoRows`. Nothing is stored, reserved or counted in this workspace and no import is created. This is a real send to Meta, which may use the event for targeting and ad measurement. Use test codes only for testing and remove them when done. Replies with the row number, whether it matched a chat customer or is sent as an in-store sale, and the Meta event name.",
      tags: TAGS,
    })
    .input(testConversionEventImportRowRequest)
    .output(testConversionEventImportRowResponse)
    .errors(possibleErrorsOnTestingConversionEventImportRow)
    .handler(async ({ context, input }) => {
      await assertConversionEventsSendNotRateLimited(
        context.workspace.id,
        context.resHeaders,
      )
      return await sendConversionImportSampleRowFromRequest({
        workspaceId: context.workspace.id,
        request: input,
      })
    }),

  listImports: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversion-events/imports",
      summary: "List conversion import jobs",
      description: withListPagingNote(
        "Returns conversion import jobs started with `conversionEvents.startImport` (previews included), most recent first. Use `conversionEvents.getImport` for one job's full detail.",
      ),
      tags: TAGS,
    })
    .input(listContactImportsPublicRequest)
    .output(publicListResponse(conversionEventImportResource))
    .errors(possibleErrorsOnListingResource)
    .handler(
      async ({ context, input }) =>
        await listConversionImportsView({
          ...input,
          workspaceId: context.workspace.id,
        }),
    ),

  getImport: workspaceTokenAuthAPI
    .route({
      method: "GET",
      path: "/v1/conversion-events/imports/{id}",
      summary: "Get conversion import job",
      description:
        "Returns one conversion import's progress, `countsByReason` (rows matched to a chat customer, sent as an in-store sale, duplicate, expired, invalid or without a usable customer) and `errorSample`, a sample of refused rows with the reason. This is where a `dryRun` preview is read. Call `conversionEvents.listImports` to find its id first.",
      tags: TAGS,
    })
    .input(conversionEventImportIdParams)
    .output(conversionEventImportResource)
    .errors(possibleErrorsOnFindingResource)
    .handler(
      async ({ context, input }) =>
        await getConversionImportView({
          workspaceId: context.workspace.id,
          id: input.id,
        }),
    ),

  cancelImport: workspaceTokenAuthAPI
    .route({
      method: "POST",
      path: CONVERSION_EVENT_IMPORT_CANCEL_TOKEN_PATH,
      summary: "Cancel conversion import",
      description:
        "Stops a conversion import. One that has not started is cancelled at once; a running one ends between two batches and keeps the events it already stored. A finished import returns 409. Allowed on a workspace whose trial has expired.",
      tags: TAGS,
    })
    .input(conversionEventImportIdParams)
    .output(cancelConversionEventImportResponse)
    .errors(possibleErrorsOnCancellingConversionEventImport)
    .handler(
      async ({ context, input }) =>
        await importService.requestCancel({
          workspaceId: context.workspace.id,
          importId: input.id,
        }),
    ),
}
