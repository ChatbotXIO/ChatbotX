"use server"

import type { ChatbotXException } from "@chatbotx.io/business/errors"
import { createImportUpload, importService } from "@chatbotx.io/business/import"
import {
  sendConversionImportSampleRowFromRequest,
  startConversionEventImportFromRequest,
} from "@chatbotx.io/business/import/conversion-event-import-request"
import { zodBigintAsString } from "@chatbotx.io/utils"
import { resolveLocale } from "@chatbotx.io/utils/ui-locale"
import {
  importHeadersPublicRequest,
  importUploadUrlPublicRequest,
} from "@/features/import/schema/public"
import {
  conversionsActionClient,
  conversionsActionClientAllowExpired,
} from "@/lib/safe-action"
import {
  assertFullConversionsScope,
  canMatchContactsByEmailOrPhone,
} from "../lib/caller-scope"
import { importRefusalOf } from "../lib/import-refusal"
import { conversionEventImportTemplateFile } from "../lib/import-template"
import { peekConversionImportHeaders } from "../lib/peek-import-headers"
import { assertConversionEventsSendNotRateLimited } from "../lib/rate-limit"
import { settleRefusal, settleSpread } from "../lib/settle-refusal"
import { uploadRefusalOf } from "../lib/upload-refusal"
import {
  conversionEventImportIdParams,
  conversionEventImportTemplateRequest,
  startConversionEventImportRequest,
  testConversionEventImportRowRequest,
} from "../schema/import"

// Imports send every row to Meta, so all of them need full contact access; a member without `emailAndPhone` imports with email / phone matching off.

export const createConversionImportUploadAction = conversionsActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(importUploadUrlPublicRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) => {
    await assertFullConversionsScope(ctx.workspaceMember)
    return await settleRefusal(
      () =>
        createImportUpload({
          ...parsedInput,
          workspaceId,
          userId: ctx.user.id,
          type: "conversionEvents",
        }),
      uploadRefusalOf,
    )
  })

/**
 * Starts a real import, or a preview with `dryRun: true`. A refusal the member
 * can act on (a busy destination, too many imports, a destination that is not
 * connected) comes back as data and is worded in the browser.
 */
export const startConversionImportAction = conversionsActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(startConversionEventImportRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) => {
    await assertFullConversionsScope(ctx.workspaceMember)
    return await settleRefusal(
      () =>
        startConversionEventImportFromRequest({
          workspaceId,
          userId: ctx.user.id,
          request: {
            ...parsedInput,
            matchContactsByEmailOrPhone: canMatchContactsByEmailOrPhone(ctx),
          },
        }),
      importRefusalOf,
    )
  })

/**
 * Posts one row of an uploaded file to Meta Test events, the browser twin
 * of `conversionEvents.testImportRow` (one function, `sendConversionImportSampleRowFromRequest`).
 * A refusal with its own code comes back as data, so the wizard shows its own
 * translation of it; any other failure is thrown. Nothing is stored.
 */
export const testConversionImportRowAction = conversionsActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(testConversionEventImportRowRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) => {
    await assertFullConversionsScope(ctx.workspaceMember)
    // Inside the run: a rate limit comes back as data, worded by the wizard.
    return await settleSpread(
      async () => {
        await assertConversionEventsSendNotRateLimited(workspaceId)
        const { rowNumber, matchedAs, event } =
          await sendConversionImportSampleRowFromRequest({
            workspaceId,
            request: {
              ...parsedInput,
              matchContactsByEmailOrPhone: canMatchContactsByEmailOrPhone(ctx),
            },
          })
        return { rowNumber, matchedAs, event }
      },
      importRefusalOf,
      (error) => ({ rowCode: sampleRowCodeOf(error) }),
    )
  })

/** The stable code of why a refused row cannot be sent (`data.rowCode`), when the refusal carries one. */
const sampleRowCodeOf = (error: ChatbotXException): string | undefined =>
  error.data &&
  "rowCode" in error.data &&
  typeof error.data.rowCode === "string"
    ? error.data.rowCode
    : undefined

/** Allowed on an expired trial: stopping an import is cleanup. */
export const cancelConversionImportAction = conversionsActionClientAllowExpired
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(conversionEventImportIdParams)
  .action(
    async ({ bindArgsParsedInputs: [workspaceId], parsedInput }) =>
      await importService.requestCancel({
        workspaceId,
        importId: parsedInput.id,
      }),
  )

/** The XLSX template in the member's language, as the public template route returns it. */
export const getConversionImportTemplateAction = conversionsActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(conversionEventImportTemplateRequest)
  .action(async ({ parsedInput, ctx }) =>
    conversionEventImportTemplateFile(
      resolveLocale(parsedInput.language ?? ctx.workspace.language),
    ),
  )

/** The headers of an uploaded file and the columns recognised by name; reads the file, so full contact access. A file that cannot be read comes back as a refusal. */
export const peekConversionImportHeadersAction = conversionsActionClient
  .bindArgsSchemas([zodBigintAsString()])
  .inputSchema(importHeadersPublicRequest)
  .action(async ({ bindArgsParsedInputs: [workspaceId], parsedInput, ctx }) => {
    await assertFullConversionsScope(ctx.workspaceMember)
    return await settleRefusal(
      () =>
        peekConversionImportHeaders({
          workspaceId,
          fileId: parsedInput.fileId,
        }),
      uploadRefusalOf,
    )
  })
